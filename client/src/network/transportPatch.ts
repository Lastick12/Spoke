import type { Route } from '../types';
import { cleanIce, selectedPath } from './policy';

let currentMode: Route = 'auto';
let allowedRelay: string | null = null;
let installed = false;
const activePeerConnections = new Set<RTCPeerConnection>();

export function hasActiveMedia(): boolean {
  return [...activePeerConnections].some(pc => pc.connectionState === 'connected' &&
    (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed'));
}

export function setTransportMode(mode: Route, relay: string | null = null): void {
  allowedRelay = relay;
  currentMode = mode;
}

export function getTransportMode(): Route {
  return currentMode;
}

function isUdpCandidateString(candidate?: string | null): boolean {
  if (!candidate) return false;
  return /\budp\b/i.test(candidate);
}

function stripUdpCandidatesFromSdp(sdp?: string): string | undefined {
  if (!sdp) return sdp;
  return sdp
    .split('\r\n')
    .filter((line) => !(line.startsWith('a=candidate:') && isUdpCandidateString(line)))
    .join('\r\n');
}

/**
 * Wraps window.RTCPeerConnection once to enforce TCP-only mode when selected
 * and track active PeerConnections for live network diagnostics.
 */
export function installTransportPatch(): void {
  if (installed || typeof window === 'undefined' || !window.RTCPeerConnection) return;
  installed = true;

  const NativePC = window.RTCPeerConnection;

  const PatchedPC = function (this: RTCPeerConnection, config?: RTCConfiguration) {
    // Freeze the policy per connection. A later retry must not change an existing call.
    const route = currentMode;
    const relay = allowedRelay;
    const pc = new NativePC(cleanIce(config || {}, route, relay));
    const setConfig = pc.setConfiguration.bind(pc);
    pc.setConfiguration = (value) => setConfig(cleanIce(value ?? {}, route, relay));
    activePeerConnections.add(pc);

    pc.addEventListener('connectionstatechange', () => {
      if (pc.connectionState === 'closed') {
        activePeerConnections.delete(pc);
      }
    });

    const origClose = pc.close.bind(pc);
    pc.close = () => {
      activePeerConnections.delete(pc);
      return origClose();
    };

    if (route !== 'tcp') return pc;

    // Chromium reinserts gathered host addresses in subsequent offers and answers. Removing
    // trickled candidates alone still lets the SFU initiate a peer-reflexive UDP connection.
    const noUdp = (desc: RTCSessionDescriptionInit): RTCSessionDescriptionInit => ({
      type: desc.type, sdp: stripUdpCandidatesFromSdp(desc.sdp),
    });
    const offer = pc.createOffer.bind(pc);
    const answer = pc.createAnswer.bind(pc);
    pc.createOffer = ((options?: RTCOfferOptions) => offer(options).then(noUdp)) as typeof pc.createOffer;
    pc.createAnswer = ((options?: RTCAnswerOptions) => answer(options).then(noUdp)) as typeof pc.createAnswer;
    for (const prop of ['localDescription', 'currentLocalDescription', 'pendingLocalDescription'] as const) {
      const getter = Object.getOwnPropertyDescriptor(NativePC.prototype, prop)?.get;
      if (!getter) continue;
      Object.defineProperty(pc, prop, { configurable: true, get() {
        const value = getter.call(pc);
        return value ? new RTCSessionDescription(noUdp(value)) : null;
      } });
    }
    const origAddIce = pc.addIceCandidate.bind(pc);
    pc.addIceCandidate = (candidate?: RTCIceCandidateInit | null) => {
      if (candidate && isUdpCandidateString(candidate.candidate)) {
        return Promise.resolve();
      }
      return origAddIce(candidate as RTCIceCandidateInit);
    };

    const origSetRemote = pc.setRemoteDescription.bind(pc);
    pc.setRemoteDescription = desc => origSetRemote(noUdp(desc));
    pc.addEventListener('icecandidate', ev => {
      if (isUdpCandidateString(ev.candidate?.candidate)) ev.stopImmediatePropagation();
    }, { capture: true });
    return pc;
  } as unknown as typeof RTCPeerConnection;

  PatchedPC.prototype = NativePC.prototype;
  Object.setPrototypeOf(PatchedPC, NativePC);
  window.RTCPeerConnection = PatchedPC;
}

interface Counters { ts: number; bytes: number; lost: number; rx: number }
const previous = new WeakMap<RTCPeerConnection, Map<string, Counters>>();

export async function collectPeerStats() {
  let protocol: 'UDP' | 'TCP' | 'TURN/TLS' | '—' = '—';
  let rttMs: number | null = null;
  let jitterMs: number | null = null;
  const videoLoss = new Map<string, number>();
  let uploadLoss: number | null = null;
  let upload = 0, download = 0;
  let video = 0, hasVideo = false, lost = 0, total = 0, audioLost = 0, audioTotal = 0;
  for (const pc of [...activePeerConnections]) {
    if (pc.connectionState !== 'connected') continue;
    try {
      const report = await pc.getStats();
      const path = selectedPath(report);
      if (path.protocol !== '—') protocol = path.protocol;
      if (path.rttMs !== null) rttMs = Math.max(rttMs ?? 0, path.rttMs);
      const old = previous.get(pc);
      const next = new Map<string, Counters>();
      for (const stat of report.values()) {
        // Receiver reports, not the local incoming stream, measure upload loss.
        if (stat.type === 'remote-inbound-rtp' && stat.kind === 'video') {
          const sent = report.get(stat.localId);
          const prev = old?.get(stat.id);
          next.set(stat.id, { ts: stat.timestamp, bytes: sent?.bytesSent ?? 0, lost: 0, rx: 0 });
          if (prev && stat.timestamp > prev.ts && sent?.bytesSent > prev.bytes &&
              Number.isFinite(stat.fractionLost) && stat.fractionLost >= 0) {
            uploadLoss = Math.max(uploadLoss ?? 0, stat.fractionLost * 100);
          }
          continue;
        }
        const inbound = stat.type === 'inbound-rtp';
        if (!inbound && stat.type !== 'outbound-rtp') continue;
        const now = {
          ts: stat.timestamp, bytes: Number(stat.bytesReceived ?? stat.bytesSent ?? 0),
          lost: Math.max(0, stat.packetsLost || 0), rx: Number(stat.packetsReceived || 0),
        };
        next.set(stat.id, now);
        const prev = old?.get(stat.id);
        if (!prev || now.ts <= prev.ts) continue;
        const kbps = Math.max(0, now.bytes - prev.bytes) * 8 / (now.ts - prev.ts);
        if (inbound) download += kbps; else upload += kbps;
        if (stat.kind === 'video' && now.bytes >= prev.bytes) {
          video += kbps;
          hasVideo = true;
        }
        if (!inbound || now.rx < prev.rx) continue;
        const delta = Math.max(0, now.lost - prev.lost);
        const count = now.rx - prev.rx + delta;
        if (stat.kind === 'video' && stat.trackIdentifier && count >= 12)
          videoLoss.set(stat.trackIdentifier, delta * 100 / count);
        lost += delta;
        total += count;
        if (stat.kind === 'audio') {
          audioLost += delta;
          audioTotal += count;
          if (typeof stat.jitter === 'number') jitterMs = Math.max(jitterMs ?? 0, Math.round(stat.jitter * 1000));
        }
      }
      previous.set(pc, next);
    } catch { /* a track can be closed while getStats is pending */ }
  }
  return {
    protocol, rttMs, jitterMs, uploadLoss, videoLoss, upload: Math.round(upload), download: Math.round(download),
    packetLossPct: total ? Math.round(lost * 1000 / total) / 10 : null,
    // Ignore tiny DTX samples when deciding to interrupt a call for a transport change.
    audioLossPct: audioTotal >= 25 ? Math.round(audioLost * 1000 / audioTotal) / 10 : null,
    videoBitrateKbps: hasVideo ? Math.round(video) : null,
  };
}

export interface StreamVideoTelemetry {
  codec: string;
  width: number | null;
  height: number | null;
  fps: number | null;
  bitrateKbps: number | null;
  jitterMs: number | null;
  packetLossPct: number | null;
  direction: 'inbound' | 'outbound';
}

const prevTrackBytes = new Map<string, { bytes: number; ts: number; lost: number; total: number }>();

export async function collectVideoTrackTelemetry(
  mediaStreamTrackId: string | undefined,
  isLocal: boolean,
): Promise<StreamVideoTelemetry | null> {
  if (!mediaStreamTrackId) return null;
  const targetType = isLocal ? 'outbound-rtp' : 'inbound-rtp';

  for (const pc of activePeerConnections) {
    if (pc.connectionState === 'closed' || pc.connectionState === 'failed') continue;
    try {
      const report = await pc.getStats();
      const codecs = new Map<string, string>();
      const mediaSources = new Map<string, string>();

      report.forEach((stat) => {
        if (stat.type === 'codec' && typeof stat.mimeType === 'string') {
          codecs.set(stat.id, stat.mimeType.replace(/^video\//i, '').toUpperCase());
        }
        if (stat.type === 'media-source' && stat.kind === 'video' && typeof stat.trackIdentifier === 'string') {
          mediaSources.set(stat.id, stat.trackIdentifier);
        }
      });

      let matched: Record<string, unknown> | null = null;
      report.forEach((stat) => {
        if (stat.type !== targetType || stat.kind !== 'video') return;
        const statObj = stat as Record<string, unknown>;
        if (!isLocal && statObj.trackIdentifier === mediaStreamTrackId) {
          matched = statObj;
        } else if (isLocal && typeof statObj.mediaSourceId === 'string') {
          if (mediaSources.get(statObj.mediaSourceId) === mediaStreamTrackId) {
            matched = statObj;
          }
        }
        // Never show telemetry from an unrelated participant.
      });

      if (!matched) continue;
      const m = matched as Record<string, unknown>;
      const codec = typeof m.codecId === 'string' ? codecs.get(m.codecId) || '—' : '—';
      const bytes = Number(isLocal ? m.bytesSent : m.bytesReceived) || 0;
      const ts = Number(m.timestamp) || Date.now();
      const lost = Number(m.packetsLost) || 0;
      const rx = Number(m.packetsReceived) || 0;
      const total = Math.max(0, rx + Math.max(0, lost));

      const key = `${isLocal ? 'out' : 'in'}:${mediaStreamTrackId || 'any'}`;
      const prev = prevTrackBytes.get(key);
      let bitrateKbps: number | null = null;
      let packetLossPct: number | null = null;
      if (prev && ts > prev.ts) {
        const dt = (ts - prev.ts) / 1000;
        if (dt > 0.2 && bytes >= prev.bytes) {
          bitrateKbps = Math.round(((bytes - prev.bytes) * 8) / dt / 1000);
        }
        if (!isLocal) {
          const dTotal = total - prev.total;
          const dLost = lost - prev.lost;
          if (dTotal > 0 && dLost >= 0) {
            packetLossPct = Math.round((dLost / dTotal) * 1000) / 10;
          }
        }
      }
      if (!prev && prevTrackBytes.size >= 64) prevTrackBytes.delete(prevTrackBytes.keys().next().value!);
      prevTrackBytes.set(key, { bytes, ts, lost, total });

      return {
        codec,
        width: typeof m.frameWidth === 'number' ? m.frameWidth : null,
        height: typeof m.frameHeight === 'number' ? m.frameHeight : null,
        fps: typeof m.framesPerSecond === 'number' ? Math.round(m.framesPerSecond) : null,
        bitrateKbps,
        jitterMs: typeof m.jitter === 'number' ? Math.round(m.jitter * 1000) : null,
        packetLossPct,
        direction: isLocal ? 'outbound' : 'inbound',
      };
    } catch {
      // ignore
    }
  }
  return null;
}
