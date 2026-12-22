import type { NotificationCue } from '../types';

type CueType = NotificationCue | 'mute' | 'unmute' | 'deafen' | 'undeafen';

let cueCtx: AudioContext | null = null;
let enabled = true;
let doNotDisturb = false;
let customSounds: Partial<Record<NotificationCue, string>> = {};
const audioCache = new Map<string, HTMLAudioElement>();

export function setSoundsEnabled(value: boolean): void {
  enabled = value;
}

export function setDoNotDisturb(value: boolean): void {
  doNotDisturb = value;
}

export function setCustomSounds(value: Partial<Record<NotificationCue, string>>): void {
  customSounds = value;
}

function getContext(): AudioContext | null {
  if (!enabled) return null;
  if (!cueCtx || cueCtx.state === 'closed') {
    cueCtx = new AudioContext();
  }
  if (cueCtx.state === 'suspended') {
    void cueCtx.resume();
  }
  return cueCtx;
}

function playTone(
  ctx: AudioContext,
  freq: number,
  startOffset: number,
  duration: number,
  gainPeak = 0.08,
  type: OscillatorType = 'sine',
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, ctx.currentTime + startOffset);
  gain.gain.setValueAtTime(0.0001, ctx.currentTime + startOffset);
  gain.gain.exponentialRampToValueAtTime(gainPeak, ctx.currentTime + startOffset + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + startOffset + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(ctx.currentTime + startOffset);
  osc.stop(ctx.currentTime + startOffset + duration + 0.02);
}

export function playCue(cue: CueType): void {
  if (!enabled || (doNotDisturb && (cue === 'join' || cue === 'leave' || cue === 'stream'))) return;
  const custom = customSounds[cue as NotificationCue];
  if (custom) {
    let audio = audioCache.get(custom);
    if (!audio) {
      audio = new Audio(custom);
      audio.preload = 'auto';
      audioCache.set(custom, audio);
    }
    audio.currentTime = 0;
    audio.volume = 0.65;
    void audio.play().catch(() => undefined);
    return;
  }
  const ctx = getContext();
  if (!ctx) return;

  switch (cue) {
    case 'join':
      playTone(ctx, 440, 0, 0.09, 0.07);
      playTone(ctx, 660, 0.08, 0.13, 0.08);
      break;
    case 'leave':
      playTone(ctx, 520, 0, 0.09, 0.07);
      playTone(ctx, 330, 0.08, 0.14, 0.07);
      break;
    case 'mute':
      playTone(ctx, 360, 0, 0.07, 0.06, 'triangle');
      playTone(ctx, 270, 0.06, 0.08, 0.06, 'triangle');
      break;
    case 'unmute':
      playTone(ctx, 320, 0, 0.06, 0.06, 'triangle');
      playTone(ctx, 480, 0.055, 0.08, 0.06, 'triangle');
      break;
    case 'deafen':
      playTone(ctx, 420, 0, 0.07, 0.07);
      playTone(ctx, 240, 0.07, 0.11, 0.07);
      break;
    case 'undeafen':
      playTone(ctx, 280, 0, 0.07, 0.07);
      playTone(ctx, 540, 0.07, 0.11, 0.07);
      break;
    case 'stream':
      playTone(ctx, 523.25, 0, 0.08, 0.06);
      playTone(ctx, 659.25, 0.07, 0.08, 0.06);
      playTone(ctx, 783.99, 0.14, 0.14, 0.07);
      break;
  }
}
