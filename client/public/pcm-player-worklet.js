class VcPcmPlayerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    // Stereo ring buffer (~250ms at 48kHz = 12000 frames) to keep A/V sync tight with zero drift
    this.capacity = 12000;
    this.left = new Float32Array(this.capacity);
    this.right = new Float32Array(this.capacity);
    this.readIdx = 0;
    this.writeIdx = 0;
    this.available = 0;

    this.port.onmessage = (ev) => {
      const buf = ev.data;
      if (!(buf instanceof ArrayBuffer)) return;
      const pcm16 = new Int16Array(buf);
      const frames = pcm16.length >> 1;
      if (frames <= 0) return;

      // If buffer is getting too full (>160ms), drop oldest samples to stay real-time
      const maxBuffered = 7680;
      if (this.available + frames > maxBuffered) {
        const drop = Math.min(this.available, this.available + frames - 2400);
        this.readIdx = (this.readIdx + drop) % this.capacity;
        this.available -= drop;
      }

      for (let i = 0; i < frames; i++) {
        const idx = i << 1;
        this.left[this.writeIdx] = pcm16[idx] / 32768;
        this.right[this.writeIdx] = pcm16[idx + 1] / 32768;
        this.writeIdx = (this.writeIdx + 1) % this.capacity;
      }
      this.available = Math.min(this.capacity, this.available + frames);
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const outL = out[0];
    const outR = out.length > 1 ? out[1] : null;
    const n = outL.length;

    if (this.available >= n) {
      for (let i = 0; i < n; i++) {
        outL[i] = this.left[this.readIdx];
        if (outR) outR[i] = this.right[this.readIdx];
        this.readIdx = (this.readIdx + 1) % this.capacity;
      }
      this.available -= n;
    } else {
      let i = 0;
      while (i < this.available) {
        outL[i] = this.left[this.readIdx];
        if (outR) outR[i] = this.right[this.readIdx];
        this.readIdx = (this.readIdx + 1) % this.capacity;
        i++;
      }
      this.available = 0;
      while (i < n) {
        outL[i] = 0;
        if (outR) outR[i] = 0;
        i++;
      }
    }
    return true;
  }
}

registerProcessor('vc-pcm-player', VcPcmPlayerProcessor);
