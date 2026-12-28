import {
  GtcrnWorkletNode,
  loadGtcrn,
  loadRnnoise,
  RnnoiseWorkletNode,
} from '@sapphi-red/web-noise-suppressor';
import gtcrnWorkletUrl from '@sapphi-red/web-noise-suppressor/gtcrnWorklet.js?url';
import gtcrnWasmUrl from '@sapphi-red/web-noise-suppressor/gtcrn.wasm?url';
import rnnoiseWorkletUrl from '@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url';
import rnnoiseWasmUrl from '@sapphi-red/web-noise-suppressor/rnnoise.wasm?url';
import rnnoiseSimdWasmUrl from '@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url';
import type { DenoiserEngine, InputMode } from '../types';

export interface MicPipelineOptions {
  deviceId: string;
  outputDeviceId: string;
  denoiser: DenoiserEngine;
  inputGainPct: number; // 50..200
  highPassEnabled: boolean;
  compressorEnabled: boolean;
  clarityEqEnabled: boolean;
  echoCancellation: boolean;
  autoGainControl: boolean;
  inputMode: InputMode;
  vadThreshold: number; // 0..100
  onLevel?: (level0to100: number, speaking: boolean) => void;
}

export type ActiveDenoiserStatus = 'gtcrn' | 'rnnoise' | 'webrtc' | 'off';

let cachedGtcrnWasm: ArrayBuffer | null = null;
let cachedRnnoiseWasm: ArrayBuffer | null = null;

async function getGtcrnWasm(): Promise<ArrayBuffer> {
  if (!cachedGtcrnWasm) {
    cachedGtcrnWasm = await loadGtcrn({ url: gtcrnWasmUrl });
  }
  return cachedGtcrnWasm;
}

async function getRnnoiseWasm(): Promise<ArrayBuffer> {
  if (!cachedRnnoiseWasm) {
    cachedRnnoiseWasm = await loadRnnoise({
      url: rnnoiseWasmUrl,
      simdUrl: rnnoiseSimdWasmUrl,
    });
  }
  return cachedRnnoiseWasm;
}

/**
 * 48kHz mono voice processing chain:
 * getUserMedia -> High-Pass (85Hz) -> Denoiser (GTCRN / RNNoise) -> Presence EQ (3.5kHz)
 * -> Compressor -> Output Gain (0..400%) + Limiter -> Analyser -> Noise Gate / PTT
 * -> MediaStreamAudioDestination + optional local loopback monitor.
 */
export class MicPipeline {
  private ctx: AudioContext | null = null;
  private rawStream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private monoInNode: GainNode | null = null;
  private highPassNode: BiquadFilterNode | null = null;
  private neuralNode: GtcrnWorkletNode | RnnoiseWorkletNode | null = null;
  private postNeuralSplitter: ChannelSplitterNode | null = null;
  private clarityEqNode: BiquadFilterNode | null = null;
  private compressorNode: DynamicsCompressorNode | null = null;
  private compWetGain: GainNode | null = null;
  private compDryGain: GainNode | null = null;
  private postCompMerge: GainNode | null = null;
  private outputGainNode: GainNode | null = null;
  private safetyLimiterNode: DynamicsCompressorNode | null = null;
  private analyser: AnalyserNode | null = null;
  private gateGain: GainNode | null = null;
  private monitorStereoMerger: ChannelMergerNode | null = null;
  private monitorGain: GainNode | null = null;
  private destNode: MediaStreamAudioDestinationNode | null = null;
  private meterTimer: number | null = null;

  private inputMode: InputMode = 'vad';
  private vadThreshold = 12;
  private muted = false;
  private pttPressed = false;
  private monitorEnabled = false;
  private gateCurrentlyOpen = false;
  private lastAboveCloseAt = 0;
  private isSpeakingNow = false;
  private activeDenoiser: ActiveDenoiserStatus = 'off';
  private outputDeviceId = 'default';
  private onLevel?: (level: number, speaking: boolean) => void;

  public resume() {
    if (this.ctx?.state === 'suspended') void this.ctx.resume().catch(()=>{});
  }

  public inputId(): string | undefined {
    const track = this.rawStream?.getAudioTracks()[0];
    return track?.readyState === 'live' ? track.getSettings().deviceId : undefined;
  }

  public isRunning(): boolean {
    return this.ctx !== null && this.rawStream !== null;
  }

  public async start(options: MicPipelineOptions): Promise<{
    track: MediaStreamTrack;
    activeDenoiser: ActiveDenoiserStatus;
  }> {
    this.stop();

    this.inputMode = options.inputMode;
    this.vadThreshold = options.vadThreshold;
    this.outputDeviceId = options.outputDeviceId || 'default';
    this.onLevel = options.onLevel;

    const useWebRtcNs = options.denoiser === 'webrtc';
    const constraints: MediaStreamConstraints = {
      audio: {
        deviceId: options.deviceId && options.deviceId !== 'default' ? { ideal: options.deviceId } : undefined,
        channelCount: 1,
        sampleRate: 48000,
        echoCancellation: options.echoCancellation,
        autoGainControl: options.autoGainControl,
        noiseSuppression: useWebRtcNs,
      },
      video: false,
    };

    const rawStream = await navigator.mediaDevices.getUserMedia(constraints);
    this.rawStream = rawStream;

    const ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    this.ctx = ctx;
    await this.applyOutputSink(this.outputDeviceId);

    const source = ctx.createMediaStreamSource(rawStream);
    this.sourceNode = source;

    // Downmix to mono before DSP so single-channel mics do not leave the right channel silent
    const monoIn = ctx.createGain();
    monoIn.channelCount = 1;
    monoIn.channelCountMode = 'explicit';
    monoIn.channelInterpretation = 'speakers';
    source.connect(monoIn);
    this.monoInNode = monoIn;

    // High-pass filter at 75Hz to remove low rumble without thinning natural voice warmth
    const highPass = ctx.createBiquadFilter();
    highPass.type = 'highpass';
    highPass.frequency.value = options.highPassEnabled ? 75 : 10;
    highPass.Q.value = 0.707;
    highPass.channelCount = 1;
    highPass.channelCountMode = 'explicit';
    monoIn.connect(highPass);
    this.highPassNode = highPass;

    // Neural denoiser (48kHz GTCRN or RNNoise on unboosted mono input)
    let afterDenoiser: AudioNode = highPass;
    this.activeDenoiser = options.denoiser === 'webrtc' ? 'webrtc' : 'off';

    if (options.denoiser === 'gtcrn') {
      try {
        const wasmBinary = await getGtcrnWasm();
        await ctx.audioWorklet.addModule(gtcrnWorkletUrl);
        const gtcrn = new GtcrnWorkletNode(ctx, {
          maxChannels: 1,
          wasmBinary: wasmBinary.slice(0),
        });
        gtcrn.channelCount = 1;
        gtcrn.channelCountMode = 'explicit';
        highPass.connect(gtcrn);
        afterDenoiser = gtcrn;
        this.neuralNode = gtcrn;
        this.activeDenoiser = 'gtcrn';
      } catch (err) {
        console.warn('[MicPipeline] GTCRN failed, attempting RNNoise fallback:', err);
        try {
          const wasmBinary = await getRnnoiseWasm();
          await ctx.audioWorklet.addModule(rnnoiseWorkletUrl);
          const rnnoise = new RnnoiseWorkletNode(ctx, {
            maxChannels: 1,
            wasmBinary: wasmBinary.slice(0),
          });
          rnnoise.channelCount = 1;
          rnnoise.channelCountMode = 'explicit';
          highPass.connect(rnnoise);
          afterDenoiser = rnnoise;
          this.neuralNode = rnnoise;
          this.activeDenoiser = 'rnnoise';
        } catch (rnErr) {
          console.warn('[MicPipeline] RNNoise fallback also failed:', rnErr);
          this.activeDenoiser = 'off';
        }
      }
    } else if (options.denoiser === 'rnnoise') {
      try {
        const wasmBinary = await getRnnoiseWasm();
        await ctx.audioWorklet.addModule(rnnoiseWorkletUrl);
        const rnnoise = new RnnoiseWorkletNode(ctx, {
          maxChannels: 1,
          wasmBinary: wasmBinary.slice(0),
        });
        rnnoise.channelCount = 1;
        rnnoise.channelCountMode = 'explicit';
        highPass.connect(rnnoise);
        afterDenoiser = rnnoise;
        this.neuralNode = rnnoise;
        this.activeDenoiser = 'rnnoise';
      } catch (err) {
        console.warn('[MicPipeline] RNNoise failed:', err);
        this.activeDenoiser = 'off';
      }
    }

    // Take channel 0 from the denoiser worklet (maxChannels=1 only populates ch0)
    const postNeuralSplitter = ctx.createChannelSplitter(2);
    afterDenoiser.connect(postNeuralSplitter);
    this.postNeuralSplitter = postNeuralSplitter;

    // Optional presence EQ (+2.2 dB at 3.8 kHz)
    const clarityEq = ctx.createBiquadFilter();
    clarityEq.type = 'peaking';
    clarityEq.frequency.value = 3800;
    clarityEq.Q.value = 0.9;
    clarityEq.gain.value = options.clarityEqEnabled ? 2.2 : 0;
    clarityEq.channelCount = 1;
    clarityEq.channelCountMode = 'explicit';
    postNeuralSplitter.connect(clarityEq, 0, 0);
    this.clarityEqNode = clarityEq;

    // Gentle voice compressor with dry/wet bypass (preserves consonant transients)
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.knee.value = 16;
    compressor.ratio.value = 2.2;
    compressor.attack.value = 0.015;
    compressor.release.value = 0.18;
    compressor.channelCount = 1;
    compressor.channelCountMode = 'explicit';

    const compWet = ctx.createGain();
    const compDry = ctx.createGain();
    compWet.channelCount = 1;
    compWet.channelCountMode = 'explicit';
    compDry.channelCount = 1;
    compDry.channelCountMode = 'explicit';
    // Gentle makeup gain (+1.3 dB -> ~1.16x) to keep voice natural and open
    compWet.gain.value = options.compressorEnabled ? 1.16 : 0;
    compDry.gain.value = options.compressorEnabled ? 0 : 1;

    const postCompMerge = ctx.createGain();
    postCompMerge.gain.value = 1;
    postCompMerge.channelCount = 1;
    postCompMerge.channelCountMode = 'explicit';

    clarityEq.connect(compressor);
    compressor.connect(compWet);
    compWet.connect(postCompMerge);

    clarityEq.connect(compDry);
    compDry.connect(postCompMerge);

    this.compressorNode = compressor;
    this.compWetGain = compWet;
    this.compDryGain = compDry;
    this.postCompMerge = postCompMerge;

    // Post-compressor output gain (0..400%) followed by a safety limiter
    const outputGain = ctx.createGain();
    outputGain.gain.value = Math.max(0, Math.min(4.0, options.inputGainPct / 100));
    outputGain.channelCount = 1;
    outputGain.channelCountMode = 'explicit';
    postCompMerge.connect(outputGain);
    this.outputGainNode = outputGain;

    const safetyLimiter = ctx.createDynamicsCompressor();
    safetyLimiter.threshold.value = -1.5;
    safetyLimiter.knee.value = 3;
    safetyLimiter.ratio.value = 20;
    safetyLimiter.attack.value = 0.001;
    safetyLimiter.release.value = 0.06;
    safetyLimiter.channelCount = 1;
    safetyLimiter.channelCountMode = 'explicit';
    outputGain.connect(safetyLimiter);
    this.safetyLimiterNode = safetyLimiter;

    // Post-gain analyser for the level meter
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.3;
    safetyLimiter.connect(analyser);
    this.analyser = analyser;

    // Hysteresis noise gate / PTT / mute gain node
    const gateGain = ctx.createGain();
    gateGain.gain.value = 0;
    gateGain.channelCount = 1;
    gateGain.channelCountMode = 'explicit';
    analyser.connect(gateGain);
    this.gateGain = gateGain;

    // Publish clean 1-channel mono to WebRTC (Opus mono plays centered in both ears on all receivers)
    const dest = ctx.createMediaStreamDestination();
    dest.channelCount = 1;
    dest.channelCountMode = 'explicit';
    gateGain.connect(dest);
    this.destNode = dest;

    // Local loopback monitor for mic test: duplicate mono to both L/R channels
    const monitorStereoMerger = ctx.createChannelMerger(2);
    // Monitoring and publication never share a gate.
    analyser.connect(monitorStereoMerger, 0, 0);
    analyser.connect(monitorStereoMerger, 0, 1);
    this.monitorStereoMerger = monitorStereoMerger;

    const monitorGain = ctx.createGain();
    monitorGain.gain.value = this.monitorEnabled ? 1 : 0;
    monitorStereoMerger.connect(monitorGain);
    monitorGain.connect(ctx.destination);
    this.monitorGain = monitorGain;

    this.gateCurrentlyOpen = false;
    this.lastAboveCloseAt = 0;
    this.syncTransmission();
    this.startMeterLoop();
    this.applyGate(false);

    const processedTrack = dest.stream.getAudioTracks()[0];
    return { track: processedTrack, activeDenoiser: this.activeDenoiser };
  }

  private async applyOutputSink(deviceId: string): Promise<void> {
    if (!this.ctx) return;
    const ctxWithSink = this.ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
    if (typeof ctxWithSink.setSinkId === 'function') {
      try {
        await ctxWithSink.setSinkId(deviceId === 'default' ? '' : deviceId);
      } catch {
        if (deviceId !== 'default') await ctxWithSink.setSinkId('').catch(() => {});
      }
    }
  }

  private startMeterLoop(): void {
    const data = new Float32Array(256);
    this.meterTimer = window.setInterval(() => {
      if (!this.analyser) return;
      this.analyser.getFloatTimeDomainData(data);
      let sumSq = 0;
      for (let i = 0; i < data.length; i++) {
        sumSq += data[i] * data[i];
      }
      const rms = Math.sqrt(sumSq / data.length);
      const level = Math.min(100, Math.round(Math.pow(Math.min(1, rms * 5.2), 0.72) * 100));

      const now = performance.now();
      let open = false;
      if (!this.muted && !this.monitorEnabled) {
        if (this.inputMode === 'ptt') {
          open = this.pttPressed;
        } else {
          // Smooth hysteresis noise gate: open at vadThreshold, close at vadThreshold - 5 with 280ms hold
          const openThr = this.vadThreshold;
          const closeThr = Math.max(2, openThr - 5);

          if (!this.gateCurrentlyOpen) {
            if (level >= openThr) {
              this.gateCurrentlyOpen = true;
              this.lastAboveCloseAt = now;
            }
          } else {
            if (level >= closeThr) {
              this.lastAboveCloseAt = now;
            } else if (now - this.lastAboveCloseAt >= 320) {
              this.gateCurrentlyOpen = false;
            }
          }
          open = this.gateCurrentlyOpen;
        }
      } else {
        this.gateCurrentlyOpen = false;
      }

      this.applyGate(open);
      const speaking = open && level > 2 && !this.muted;
      this.isSpeakingNow = speaking;
      this.onLevel?.(this.muted && !this.monitorEnabled ? 0 : level, speaking);
    }, 15);
  }

  private applyGate(open: boolean): void {
    if (!this.gateGain || !this.ctx) return;
    const target = open ? 1 : 0;
    // Fast 4ms attack prevents clipping first consonant; smooth 50ms release avoids abrupt cut
    this.gateGain.gain.setTargetAtTime(target, this.ctx.currentTime, open ? 0.004 : 0.05);
  }

  public updateControls(params: {
    muted?: boolean;
    pttPressed?: boolean;
    inputMode?: InputMode;
    vadThreshold?: number;
    monitorEnabled?: boolean;
    inputGainPct?: number;
    highPassEnabled?: boolean;
    compressorEnabled?: boolean;
    clarityEqEnabled?: boolean;
    outputDeviceId?: string;
  }): void {
    if (params.muted !== undefined) this.muted = params.muted;
    if (params.pttPressed !== undefined) this.pttPressed = params.pttPressed;
    if (params.inputMode !== undefined) this.inputMode = params.inputMode;
    if (params.vadThreshold !== undefined) this.vadThreshold = params.vadThreshold;

    const now = this.ctx?.currentTime ?? 0;
    if (params.inputGainPct !== undefined && this.outputGainNode && this.ctx) {
      const g = Math.max(0, Math.min(4.0, params.inputGainPct / 100));
      this.outputGainNode.gain.setTargetAtTime(g, now, 0.015);
    }
    if (params.highPassEnabled !== undefined && this.highPassNode && this.ctx) {
      this.highPassNode.frequency.setTargetAtTime(params.highPassEnabled ? 75 : 10, now, 0.02);
    }
    if (params.clarityEqEnabled !== undefined && this.clarityEqNode && this.ctx) {
      this.clarityEqNode.gain.setTargetAtTime(params.clarityEqEnabled ? 2.2 : 0, now, 0.02);
    }
    if (params.compressorEnabled !== undefined && this.compWetGain && this.compDryGain && this.ctx) {
      this.compWetGain.gain.setTargetAtTime(params.compressorEnabled ? 1.16 : 0, now, 0.02);
      this.compDryGain.gain.setTargetAtTime(params.compressorEnabled ? 0 : 1, now, 0.02);
    }
    if (params.monitorEnabled !== undefined) {
      this.monitorEnabled = params.monitorEnabled;
      if (this.monitorGain && this.ctx) {
        this.monitorGain.gain.setTargetAtTime(this.monitorEnabled ? 1 : 0, now, 0.015);
      }
    }
    // Block the outgoing track synchronously even while the renderer is throttled.
    this.syncTransmission();
    if (params.outputDeviceId !== undefined) {
      this.outputDeviceId = params.outputDeviceId;
      void this.applyOutputSink(this.outputDeviceId);
    }
  }

  private syncTransmission() {
    const blocked = this.muted || this.monitorEnabled || (this.inputMode === 'ptt' && !this.pttPressed);
    const track = this.destNode?.stream.getAudioTracks()[0];
    if (track) track.enabled = !blocked;
    if (blocked && this.gateGain && this.ctx) {
      this.gateGain.gain.cancelScheduledValues(this.ctx.currentTime);
      this.gateGain.gain.setValueAtTime(0, this.ctx.currentTime);
      this.gateCurrentlyOpen = false;
    }
  }

  public getIsSpeaking(): boolean {
    return this.isSpeakingNow;
  }

  public getActiveDenoiser(): ActiveDenoiserStatus {
    return this.activeDenoiser;
  }

  public stop(): void {
    if (this.meterTimer !== null) {
      clearInterval(this.meterTimer);
      this.meterTimer = null;
    }
    try {
      this.neuralNode?.destroy();
    } catch {
      // ignore
    }
    this.neuralNode = null;
    try {
      this.sourceNode?.disconnect();
      this.monoInNode?.disconnect();
      this.highPassNode?.disconnect();
      this.postNeuralSplitter?.disconnect();
      this.clarityEqNode?.disconnect();
      this.compressorNode?.disconnect();
      this.compWetGain?.disconnect();
      this.compDryGain?.disconnect();
      this.postCompMerge?.disconnect();
      this.outputGainNode?.disconnect();
      this.safetyLimiterNode?.disconnect();
      this.analyser?.disconnect();
      this.gateGain?.disconnect();
      this.monitorStereoMerger?.disconnect();
      this.monitorGain?.disconnect();
    } catch {
      // ignore
    }
    this.sourceNode = null;
    this.monoInNode = null;
    this.highPassNode = null;
    this.postNeuralSplitter = null;
    this.clarityEqNode = null;
    this.compressorNode = null;
    this.compWetGain = null;
    this.compDryGain = null;
    this.postCompMerge = null;
    this.outputGainNode = null;
    this.safetyLimiterNode = null;
    this.analyser = null;
    this.gateGain = null;
    this.monitorStereoMerger = null;
    this.monitorGain = null;
    this.destNode?.stream.getTracks().forEach(track => track.stop());
    this.destNode = null;

    if (this.rawStream) {
      for (const t of this.rawStream.getTracks()) {
        t.stop();
      }
      this.rawStream = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.isSpeakingNow = false;
    this.gateCurrentlyOpen = false;
  }
}
