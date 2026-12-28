import { VideoPreset, VideoQuality, type RemoteTrackPublication } from 'livekit-client';
import type { StreamQualityMode, UserSettings } from '../types';

type Preset = UserSettings['sharePreset'];
const samples = new WeakMap<RemoteTrackPublication, {bad: number; good: number; worst: number}>();

export function setViewerQuality(pub: RemoteTrackPublication, mode: StreamQualityMode) {
  samples.delete(pub);
  pub.setVideoQuality(mode === 'low' ? VideoQuality.LOW : mode === 'medium' ? VideoQuality.MEDIUM : VideoQuality.HIGH);
}

export function adaptViewer(pub: RemoteTrackPublication, loss: ReadonlyMap<string, number>) {
  const id = pub.track?.mediaStreamTrack.id;
  const pct = id && loss.get(id);
  if (typeof pct !== 'number') return;
  const s = samples.get(pub) ?? {bad: 0, good: 0, worst: 0};
  samples.set(pub, s);
  s.bad = pct >= 5 ? s.bad + 1 : 0;
  s.worst = pct >= 9 ? s.worst + 1 : 0;
  s.good = pct < 2 ? s.good + 1 : 0;
  if (s.worst === 2) pub.setVideoQuality(VideoQuality.LOW);
  else if (s.bad === 2) pub.setVideoQuality(VideoQuality.MEDIUM);
  else if (s.good === 5) pub.setVideoQuality(VideoQuality.HIGH);
}

function layers(p: Preset) {
  const ceiling = Math.round(p.bitrateMbps * 450_000);
  const two = p.resolution === '720p';
  return [
    {rate: Math.min(two ? 900000 : 800000, two ? ceiling : Math.round(ceiling * .6)), fps: Math.min(two ? 24 : 15, p.fps)},
    {rate: Math.min(2200000, ceiling), fps: Math.min(30, p.fps)},
    {rate: Math.round(p.bitrateMbps * 1_000_000), fps: p.fps},
  ];
}

export function simulcastPresets(p: Preset) {
  const [low, mid] = layers(p);
  const result = [new VideoPreset(854, 480, low.rate, low.fps)];
  if (p.resolution !== '720p') result.push(new VideoPreset(1280, 720, mid.rate, mid.fps));
  return result;
}

// Chromium encodes q / h / f in increasing resolution order. Actual negotiated
// encodings may differ for small windows or a single scalable AV1 stream.
export function configureLayers(encodings: RTCRtpEncodingParameters[], preset: Preset, limited: boolean) {
  const rates = layers(preset);
  const ordered = [...encodings].sort((a,b) => (b.scaleResolutionDownBy ?? 1) - (a.scaleResolutionDownBy ?? 1));
  ordered.forEach((item, index) => {
    const top = index === ordered.length - 1;
    const target = rates[top ? 2 : index === 0 ? 0 : 1];
    item.maxBitrate = Math.round(target.rate * (top && limited ? .65 : 1));
    item.maxFramerate = target.fps;
  });
}

// Keep adaptation state scoped to this publication, including after a hot swap.
export class ScreenBudget {
  private bad = 0;
  private good = 0;
  private limited = false;
  private pending = false;
  constructor(readonly preset: Preset) {}
  async apply(sender: RTCRtpSender, limited = false) {
    if (this.pending) return;
    this.pending = true;
    try {
      const params = sender.getParameters();
      if (!params.encodings.length) return;
      configureLayers(params.encodings, this.preset, limited);
      params.degradationPreference = this.preset.scenario === 'cinema' ? 'maintain-resolution' : 'maintain-framerate';
      await sender.setParameters(params);
      this.limited = limited;
    } catch { /* browser retains its own bandwidth estimator; retry on the next sample */ }
    finally { this.pending = false; }
  }
  observe(sender: RTCRtpSender, pct: number | null) {
    if (pct === null) return;
    this.bad = pct >= 6 ? this.bad + 1 : 0;
    this.good = pct < 2 ? this.good + 1 : 0;
    if (!this.limited && this.bad >= 2) void this.apply(sender, true);
    if (this.limited && this.good >= 6) void this.apply(sender, false);
  }
}
