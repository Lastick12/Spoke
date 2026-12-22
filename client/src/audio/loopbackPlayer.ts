/**
 * Bridges native Windows WASAPI process-excluded loopback PCM (48kHz stereo Int16LE)
 * from Electron main process into a live WebRTC MediaStreamTrack via AudioWorklet.
 * Completely excludes Spoke.exe's own process tree so participants never hear themselves echoed on stream.
 */
export class NativeLoopbackAudio {
  private ctx: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private destNode: MediaStreamAudioDestinationNode | null = null;
  private unsubIpc: (() => void) | null = null;
  private active = false;

  public async start(options?: {
    targetSourceId?: string;
    isolateWindow?: boolean;
  }): Promise<{ track: MediaStreamTrack; mode: 'window-pid' | 'system-exclude' } | null> {
    await this.stop();
    if (!window.vcAPI?.startNativeLoopback || !window.vcAPI?.onLoopbackPcm) {
      return null;
    }

    const res = await window.vcAPI.startNativeLoopback(options);
    if (!res.ok) {
      console.warn('[Loopback] Native WASAPI loopback unavailable:', res.error);
      return null;
    }

    try {
      const ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      this.ctx = ctx;

      const workletUrl = new URL('./pcm-player-worklet.js', window.location.href).toString();
      await ctx.audioWorklet.addModule(workletUrl);

      const node = new AudioWorkletNode(ctx, 'vc-pcm-player', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      this.workletNode = node;

      const dest = ctx.createMediaStreamDestination();
      dest.channelCount = 2;
      dest.channelCountMode = 'explicit';
      node.connect(dest);
      this.destNode = dest;

      this.unsubIpc = window.vcAPI.onLoopbackPcm((chunk: Uint8Array) => {
        if (!this.workletNode) return;
        const copy = new Uint8Array(chunk.byteLength);
        copy.set(chunk);
        this.workletNode.port.postMessage(copy.buffer, [copy.buffer]);
      });

      this.active = true;
      const track = dest.stream.getAudioTracks()[0] || null;
      if (!track) {
        await this.stop();
        return null;
      }
      return { track, mode: res.mode || 'system-exclude' };
    } catch (err) {
      console.warn('[Loopback] Failed to initialize PCM worklet:', err);
      await this.stop();
      return null;
    }
  }

  public async stop(): Promise<void> {
    if (this.unsubIpc) {
      this.unsubIpc();
      this.unsubIpc = null;
    }
    if (this.active || window.vcAPI?.stopNativeLoopback) {
      this.active = false;
      try {
        await window.vcAPI?.stopNativeLoopback();
      } catch {
        // ignore
      }
    }
    try {
      this.workletNode?.disconnect();
    } catch {
      // ignore
    }
    this.workletNode = null;
    this.destNode = null;
    if (this.ctx) {
      try {
        await this.ctx.close();
      } catch {
        // ignore
      }
      this.ctx = null;
    }
  }
}
