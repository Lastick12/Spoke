interface ManagedRemoteAudio {
  key: string;
  identity: string;
  kind: 'voice' | 'stream';
  stream: MediaStream;
  dummyEl: HTMLAudioElement;
  source: MediaStreamAudioSourceNode;
  extraNodes: AudioNode[];
  gain: GainNode;
  volumePct: number;
}

/**
 * Plays remote LiveKit audio tracks through WebAudio GainNode so every participant
 * and every screen share supports 0..200% volume control and output device switching.
 * Keeps hidden <audio> elements mounted in DOM and retains intermediate AudioNodes
 * so Chromium does not suspend voice playback during WebRTC SDP renegotiation.
 */
export class RemoteAudioManager {
  private ctx: AudioContext | null = null;
  private hostContainer: HTMLDivElement | null = null;
  private entries = new Map<string, ManagedRemoteAudio>();
  private deafened = false;
  private outputDeviceId = 'default';

  private ensureHostContainer(): HTMLDivElement {
    if (this.hostContainer && document.body.contains(this.hostContainer)) {
      return this.hostContainer;
    }
    const div = document.createElement('div');
    div.id = 'vc-remote-audio-host';
    div.style.position = 'fixed';
    div.style.left = '-9999px';
    div.style.top = '-9999px';
    div.style.width = '0';
    div.style.height = '0';
    div.style.overflow = 'hidden';
    div.style.pointerEvents = 'none';
    document.body.appendChild(div);
    this.hostContainer = div;
    return div;
  }

  private ensureContext(): AudioContext {
    if (!this.ctx || this.ctx.state === 'closed') {
      try {
        this.ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
      } catch {
        this.ctx = new AudioContext({ latencyHint: 'interactive' });
      }
      void this.applySinkId(this.outputDeviceId);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private async applySinkId(deviceId: string): Promise<void> {
    if (!this.ctx) return;
    const ctxWithSink = this.ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
    if (typeof ctxWithSink.setSinkId === 'function') {
      try {
        await ctxWithSink.setSinkId(deviceId === 'default' ? '' : deviceId);
      } catch (err) {
        if (deviceId !== 'default') await ctxWithSink.setSinkId('').catch(() => {});
      }
    }
  }

  public async setOutputDevice(deviceId: string): Promise<void> {
    this.outputDeviceId = deviceId || 'default';
    await this.applySinkId(this.outputDeviceId);
  }

  public setDeafened(deafened: boolean): void {
    this.deafened = deafened;
    for (const entry of this.entries.values()) {
      this.updateGain(entry);
    }
  }

  public hasTrack(key: string): boolean {
    return this.entries.has(key);
  }

  public attachTrack(
    key: string,
    identity: string,
    kind: 'voice' | 'stream',
    mediaStreamTrack: MediaStreamTrack,
    initialVolumePct: number,
  ): void {
    this.detachTrack(key);
    const ctx = this.ensureContext();
    const host = this.ensureHostContainer();
    const stream = new MediaStream([mediaStreamTrack]);

    // Mount muted <audio> in DOM so Chromium keeps WebRTC audio decoding alive across SDP renegotiations
    const dummyEl = document.createElement('audio');
    dummyEl.srcObject = stream;
    dummyEl.muted = true;
    dummyEl.autoplay = true;
    host.appendChild(dummyEl);
    void dummyEl.play().catch(() => {});

    const source = ctx.createMediaStreamSource(stream);
    const gain = ctx.createGain();
    const extraNodes: AudioNode[] = [];

    if (kind === 'voice') {
      // Center mono voice symmetrically in both ears and retain intermediate nodes against GC
      const monoVoice = ctx.createGain();
      monoVoice.channelCount = 1;
      monoVoice.channelCountMode = 'explicit';
      monoVoice.channelInterpretation = 'speakers';
      const merger = ctx.createChannelMerger(2);
      source.connect(monoVoice);
      monoVoice.connect(merger, 0, 0);
      monoVoice.connect(merger, 0, 1);
      merger.connect(gain);
      extraNodes.push(monoVoice, merger);
    } else {
      source.connect(gain);
    }
    gain.connect(ctx.destination);

    const entry: ManagedRemoteAudio = {
      key,
      identity,
      kind,
      stream,
      dummyEl,
      source,
      extraNodes,
      gain,
      volumePct: initialVolumePct,
    };
    this.entries.set(key, entry);
    this.updateGain(entry);
  }

  public detachTrack(key: string): void {
    const existing = this.entries.get(key);
    if (!existing) return;
    try {
      existing.source.disconnect();
      for (const node of existing.extraNodes) {
        node.disconnect();
      }
      existing.gain.disconnect();
      existing.dummyEl.pause();
      existing.dummyEl.srcObject = null;
      existing.dummyEl.remove();
    } catch {
      // ignore
    }
    this.entries.delete(key);
  }

  public detachByIdentity(identity: string, kind?: 'voice' | 'stream'): void {
    for (const [key, entry] of Array.from(this.entries.entries())) {
      if (entry.identity === identity && (!kind || entry.kind === kind)) {
        this.detachTrack(key);
      }
    }
  }

  public ensureAllPlaying(): void {
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    for (const entry of this.entries.values()) {
      if (entry.dummyEl.paused) {
        void entry.dummyEl.play().catch(() => {});
      }
      this.updateGain(entry);
    }
  }

  public setVolume(identity: string, kind: 'voice' | 'stream', volumePct: number): void {
    for (const entry of this.entries.values()) {
      if (entry.identity === identity && entry.kind === kind) {
        entry.volumePct = volumePct;
        this.updateGain(entry);
      }
    }
  }

  private updateGain(entry: ManagedRemoteAudio): void {
    const target = this.deafened ? 0 : Math.max(0, Math.min(2, entry.volumePct / 100));
    if (this.ctx) {
      entry.gain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.015);
    } else {
      entry.gain.gain.value = target;
    }
  }

  public disposeAll(): void {
    for (const key of Array.from(this.entries.keys())) {
      this.detachTrack(key);
    }
  }
}
