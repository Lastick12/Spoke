import { mediaRoom } from './media';
import { RoomEvent, Track, type RemoteTrack } from 'livekit-client';
import type { Route, TransportMode } from '../types';
import { asWebSocket, getRelay, post, prepareEndpoint, type Access } from './endpoints';
import { routeLabel, routesFor, selectedPath } from './policy';
import { setTransportMode } from './transportPatch';

export function rtcOptions(route: Route, turn: string | null, probe = false) {
  setTransportMode(route, turn);
  return {
    autoSubscribe: false,
    rtcConfig: route === 'relay' ? { iceTransportPolicy: 'relay' as const } : { iceServers: [] },
    websocketTimeout: probe ? 5000 : 8000, peerConnectionTimeout: probe ? 6500 : 10_000, maxRetries: 0,
  };
}

// A loop through two SFU participants proves that RTP is exchanged. Never opens a device
// or attaches the test audio to a speaker. The test only runs before joining a server.
async function loop(data: { source: string; sink: string }, base: string, route: Route, turn: string | null, signal: AbortSignal, key?: string) {
  const sink = await mediaRoom(key);
  const source = await mediaRoom(key);
  let context: AudioContext | undefined;
  let tone: OscillatorNode | undefined;
  let mic: MediaStreamTrack | undefined;
  let received: RemoteTrack | undefined;
  const close = () => Promise.allSettled([sink.disconnect(), source.disconnect()]);
  const cancel = () => { void close(); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    context = new AudioContext({ sampleRate: 48000 });
    const analyser = context.createAnalyser();
    const samples = new Float32Array(analyser.fftSize);
    sink.on(RoomEvent.TrackSubscribed, track => {
      received = track;
      const audio = document.createElement('audio');
      audio.muted = true;
      track.attach(audio);
      void audio.play();
      context?.createMediaStreamSource(new MediaStream([track.mediaStreamTrack])).connect(analyser);
    });
    const options = rtcOptions(route, turn, true);
    await Promise.all([
      sink.connect(asWebSocket(base), data.sink, { ...options, autoSubscribe: true }),
      source.connect(asWebSocket(base), data.source, options),
    ]);
    signal.throwIfAborted();
    const out = context.createMediaStreamDestination();
    tone = context.createOscillator();
    tone.frequency.value = 440;
    tone.connect(out);
    tone.start();
    await context.resume();
    mic = out.stream.getAudioTracks()[0];
    await source.localParticipant.publishTrack(mic, {
      source: Track.Source.Microphone, dtx: false, red: false, audioPreset: { maxBitrate: 16000 },
    });
    const until = performance.now() + 5000;
    while (performance.now() < until) {
      signal.throwIfAborted();
      const report = await received?.getRTCStatsReport();
      analyser.getFloatTimeDomainData(samples);
      if (report && Array.from(report.values()).some(s =>
        s.type === 'inbound-rtp' && s.kind === 'audio' && s.packetsReceived >= 5 && s.bytesReceived > 0 && samples.some(v => Math.abs(v) > 0.001))) {
        const path = selectedPath(report);
        return path.protocol === '—' ? routeLabel(route) : path.protocol;
      }
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    throw new Error('Нет входящих аудиопакетов');
  } finally {
    signal.removeEventListener('abort', cancel);
    received?.detach();
    tone?.stop();
    mic?.stop();
    if (context) await context.close().catch(() => undefined);
    await close();
  }
}

export async function checkVoice(access: Access, mode: TransportMode, onStep: (status: string) => void, signal: AbortSignal, devMode = false) {
  onStep('Проверяю сервер…');
  const base = await prepareEndpoint(access);
  const started = performance.now();
  const response = await fetch(base + '/api/health', {
    redirect: 'error', cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
  });
  const health = await response.json();
  if (health.encryptedMedia && !access.mediaKey) throw new Error('Вставьте полное приглашение.');
  if (!response.ok || !health.ok) throw new Error('Сервер не ответил на проверку.');
  const ms = Math.round(performance.now() - started);
  if (!health.protocolVersion || health.protocolVersion < 2) {
    return !devMode ? `Сервер доступен. Для проверки звука ${!access.password ? "введите пароль" : "обновите сервер"}.` : `Сервер доступен за ${ms} мс. Для проверки голоса нужен сервер 1.3.`;
  }
  if (!health.mediaReady) throw new Error('Сервер отвечает, но голосовая связь восстанавливается. Повторите через несколько секунд.');
  if (!access.password) return !devMode ? `Сервер доступен. Для проверки звука ${!access.password ? "введите пароль" : "обновите сервер"}.` : `Сервер доступен за ${ms} мс. Для теста голоса нужен пароль.`;
  const turn = getRelay(health.turn);
  try {
    for (const route of routesFor(mode, turn)) {
      signal.throwIfAborted();
      onStep(!devMode ? "Проверяю звук…" : `Сервер отвечает. Проверяю звук через ${routeLabel(route)}…`);
      const data = await post(base, '/api/voice-check', { password: access.password }, signal);
      try {
        const transport = await loop(data, base, route, turn, signal, access.mediaKey);
        return !devMode ? "Тестовый звук получен. Связь работает." : `Тестовый звук получен · ${transport} · ответ сервера ${ms} мс`;
      } catch (reason) {
        console.warn('[Voice check]', route, reason instanceof Error ? reason.message : 'unavailable');
        signal.throwIfAborted();
      }
    }
    throw new Error(!devMode ? "Вход работает, но звук не дошёл. Попросите создателя сервера проверить подключение." : `Вход работает, но тестовый звук не дошёл. Проверьте TCP ${health.tcpPort}${mode === 'auto' ? ' и UDP ' + health.udpPort : ''} у хоста.`);
  } finally {
    setTransportMode(mode);
  }
}
