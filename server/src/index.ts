import fs from 'node:fs';
import { type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { createServer, isIPv4 } from 'node:net';
import path from 'node:path';
import { AccessToken } from 'livekit-server-sdk';
import { WebSocketServer, WebSocket } from 'ws';
import { loadOrCreateConfig, renewAccess, saveConfig, type RoomDefinition } from './config.js';
import { superviseLiveKit } from './livekit.js';
import { createEndpoints, resolveSecurity } from './secureEndpoint.js';
import { isSignalPath, relaySignal, relayValidation } from './signaling.js';
import { pickBindIp, selectNetworks } from './network.js';
import {
  fetchPublicIpv4Http,
  isPrivateOrCgnatIpv4,
  setupUpnpPortForwarding,
  type UpnpSession,
} from './upnp.js';

interface ParticipantState {
  identity: string;
  name: string;
  roomId: string | null;
  muted: boolean;
  deafened: boolean;
  streaming: boolean;
  streamTitle: string | null;
  avatarColor: string | null;
  speaking: boolean;
}

interface ClientSession {
  ws: WebSocket;
  state: ParticipantState;
}

function parseCliArgs(argv: string[]): {
  ip?: string;
  mode?: 'public' | 'radmin' | 'tailscale' | 'lan';
  password?: string;
  baseDir?: string;
} {
  const result: {
    ip?: string;
    mode?: 'public' | 'radmin' | 'tailscale' | 'lan';
    password?: string;
    baseDir?: string;
  } = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--ip' && argv[i + 1]) {
      result.ip = argv[++i];
    } else if (arg === '--mode' && argv[i + 1]) {
      const m = argv[++i];
      if (m === 'public' || m === 'radmin' || m === 'tailscale' || m === 'lan') {
        result.mode = m;
      }
    } else if (arg === '--public' || arg === '--direct') {
      result.mode = 'public';
    } else if (arg === '--tailscale') {
      result.mode = 'tailscale';
    } else if (arg === '--radmin') {
      result.mode = 'radmin';
    } else if (arg === '--password' && argv[i + 1]) {
      result.password = argv[++i];
    } else if (arg === '--dir' && argv[i + 1]) {
      result.baseDir = argv[++i];
    }
  }
  return result;
}

function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 64 * 1024) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? (JSON.parse(raw) as T) : ({} as T));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': 'vcapp://app',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-VC-Password',
  });
  res.end(body);
}

function slugifyRoomId(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return `${base || 'room'}-${Date.now().toString(36).slice(-4)}`;
}

async function main(): Promise<void> {
  const cli = parseCliArgs(process.argv.slice(2));
  const baseDir = path.resolve(cli.baseDir || process.env.VC_BASE_DIR || process.cwd());

  const embedded = process.argv.includes('--embedded');
  if (embedded && !process.send) throw new Error('Встроенный режим запускается из Spoke.');
  let stopping = false;
  const stopEarly = (msg: unknown) => { if (msg === 'shutdown') stopping = true; };
  if (embedded) process.on('message', stopEarly);
  const options = embedded ? await new Promise<{ name: string; password: string; renew?: boolean; addresses?: string[]; internet: boolean; upnp: boolean }>(
    resolve => process.once('message', resolve)) : undefined;
  if (stopping) return process.exit(0);
  const { config, configPath } = loadOrCreateConfig(baseDir);
  const manualIndex = process.argv.indexOf('--networks');
  const multi = embedded || manualIndex >= 0 || process.argv.includes('--auto') ||
    (!cli.mode && !cli.ip && config.bindIp === 'auto' && !process.env.VC_BIND_IP);
  const choices = multi ? selectNetworks(options ? options.addresses :
    manualIndex >= 0 ? (process.argv[manualIndex + 1] || '').split(',') : undefined) : [];
  const addresses = choices.map(c => c.address);
  if (options) {
    config.serverName = options.name;
    if (options.renew || (options.password && options.password !== config.password)) {
      renewAccess(config, options.password || undefined);
    }
    saveConfig(configPath, config);
  }
  if (cli.password || process.argv.includes('--rotate')) {
    if (cli.password && !/^[!-~]{12,96}$/.test(cli.password)) throw new Error('Минимум 12 символов для пароля.');
    renewAccess(config, cli.password);
    saveConfig(configPath, config);
  }

  const preferredIp = cli.ip || process.env.VC_BIND_IP || config.bindIp;
  const isPublicMode = options ? options.internet === true : cli.mode === 'public' || preferredIp === 'public';

  console.log('============================================================');
  console.log('  SPOKE SERVER - Голосовой чат с видеодемками');
  console.log('============================================================');

  const security = await resolveSecurity(baseDir, config);
  const capabilities = {
    protocolVersion: 3,
    encryptedMedia: true,
    version: '1.5.0',
    turn: security.turn ? `turns:${security.turn.domain}:${security.turn.port}?transport=tcp` : null,
    tcpPort: config.tcpPort, udpPort: config.udpPort,
  };
  let nodeIp: string;
  let ipSource: string;
  let lanIpForRouter = '127.0.0.1';
  let upnpSession: UpnpSession | null = null;

  if (isPublicMode) {
    const lanPick = pickBindIp('auto', 'lan');
    const outgoing = choices.find(c => c.kind === 'lan');
    if (multi && !outgoing && addresses.length) throw new Error('Для интернета выберите также домашнюю сеть.');
    lanIpForRouter = outgoing?.address || lanPick.ip;
    console.log(`Режим: ПРЯМОЕ ПОДКЛЮЧЕНИЕ ПО БЕЛОМУ IP (без Radmin / Tailscale)`);
    console.log(`Локальный IP этого ПК в домашней сети: ${lanIpForRouter}`);
    console.log('Поиск роутера (UPnP) и авто-проброс портов...');

    const portSpecs = [
      { port: config.apiPort, protocol: 'TCP' as const, description: 'Spoke HTTPS + WSS' },
      { port: config.tcpPort, protocol: 'TCP' as const, description: 'Spoke ICE TCP' },
      { port: config.udpPort, protocol: 'UDP' as const, description: 'Spoke ICE UDP' },
      ...(security.turn && !security.turn.internalPort ? [{ port: security.turn.port, protocol: 'TCP' as const, description: 'Spoke TURN TLS' }] : []),
    ];
    const manual = cli.ip && cli.ip !== 'public' ? cli.ip : null;
    if (manual && isPrivateOrCgnatIpv4(manual)) throw new Error('В --public --ip укажите публичный IPv4.');
    if ((!options || options.upnp) && !process.argv.includes('--no-upnp')) upnpSession = await setupUpnpPortForwarding(lanIpForRouter, portSpecs);
    const wan = upnpSession?.externalIp;
    if (wan && isPrivateOrCgnatIpv4(wan) && !manual) {
      console.warn('[Сеть] На WAN внутренний адрес. За CGNAT прямой вход обычно недоступен. Проверьте VPN или другой хост.');
    }
    const routerIp = wan && !isPrivateOrCgnatIpv4(wan) ? wan : null;
    const external = manual || routerIp || (process.argv.includes('--offline') ? null : await fetchPublicIpv4Http());
    if (!external || isPrivateOrCgnatIpv4(external)) {
      await upnpSession?.cleanup();
      throw new Error('Белый IPv4 не определён. Укажите --public --ip с известным адресом или запустите в режиме LAN/VPN.');
    }
    nodeIp = external;
    ipSource = manual ? 'вручную' : routerIp ? 'UPnP' : 'внешняя проверка IP';
    const missing = portSpecs.filter(s => !upnpSession?.mapped.includes(s));
    if (missing.length) {
      console.warn(`Проверьте проброс на ${lanIpForRouter}: ${missing.map(s => s.port + '/' + s.protocol).join(', ')}.`);
    } else console.log('[UPnP] Роутер принял правила. Доступ извне проверяется с другого подключения.');
  } else {
    const vpnMode = cli.mode && cli.mode !== 'public' ? cli.mode : undefined;
    const picked = multi ? { ip: addresses[0] || '127.0.0.1', source: 'Spoke', candidates: choices }
      : pickBindIp(preferredIp, vpnMode);
    nodeIp = picked.ip;
    ipSource = picked.source;
    if (picked.candidates.length > 0) {
      console.log('Найденные сетевые интерфейсы:');
      for (const c of picked.candidates) {
        const marker = c.address === nodeIp ? ' <-- выбран' : '';
        console.log(`  [${c.kind.padEnd(9)}] ${c.address.padEnd(16)} (${c.name})${marker}`);
      }
    }
  }

  console.log(`Привязка медиа-сервера: ${nodeIp} (${ipSource})`);
  console.log('Запуск LiveKit SFU...');

  if (!isIPv4(nodeIp)) throw new Error('Для --ip нужен адрес IPv4.');
  // Share the LAN hint only with invited clients, never on the public health endpoint.
  const lan = multi && addresses.length ? addresses.join(',') : isPublicMode && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(lanIpForRouter)
    ? lanIpForRouter : undefined;
  if (embedded && (stopping || !process.connected)) {
    await upnpSession?.cleanup();
    return process.exit(0);
  }
  const livekit = await superviseLiveKit(baseDir, config, nodeIp, security.turn, lan).catch(async (err) => {
    await upnpSession?.cleanup();
    throw err;
  });
  const startedAt = Date.now();
  const sessions = new Map<string, ClientSession>();

  function getRoomsSnapshot() {
    const participants = Array.from(sessions.values()).map((s) => s.state);
    return config.rooms.map((room) => ({
      ...room,
      participants: participants.filter((p) => p.roomId === room.id),
    }));
  }

  function broadcastState(): void {
    const payload = JSON.stringify({
      type: 'state',
      serverName: config.serverName,
      rooms: getRoomsSnapshot(),
      onlineCount: sessions.size,
    });
    for (const session of sessions.values()) {
      if (session.ws.readyState === WebSocket.OPEN) {
        session.ws.send(payload);
      }
    }
  }

  // Brute-force protection (5 failed attempts -> 5 minute block per IP)
  const failedAuthMap = new Map<string, { count: number; blockedUntil: number; firstAt: number }>();

  function getRemoteIp(req: IncomingMessage): string {
    return (req.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
  }

  function isRateLimited(ip: string): boolean {
    if (ip === '127.0.0.1' || ip === '::1') return false;
    const rec = failedAuthMap.get(ip);
    if (!rec) return false;
    const now = Date.now();
    if (rec.blockedUntil > now) return true;
    if (now - rec.firstAt > 5 * 60 * 1000) {
      failedAuthMap.delete(ip);
      return false;
    }
    return false;
  }

  function recordAuthFailure(ip: string): void {
    if (ip === '127.0.0.1' || ip === '::1') return;
    const now = Date.now();
    const rec = failedAuthMap.get(ip);
    if (!rec || now - rec.firstAt > 5 * 60 * 1000) {
      failedAuthMap.set(ip, { count: 1, blockedUntil: 0, firstAt: now });
      return;
    }
    rec.count += 1;
    if (rec.count >= 5) {
      rec.blockedUntil = now + 5 * 60 * 1000;
      console.warn(`[Security] IP ${ip} временно заблокирован на 5 мин (5 неверных паролей)`);
    }
  }

  function clearAuthFailure(ip: string): void {
    failedAuthMap.delete(ip);
  }

  function roleOf(value: unknown) {
    if (typeof value !== 'string' || !value || Date.now() >= config.expires) return null;
    if (value === config.owner) return 'owner';
    if (value === config.admin) return 'admin';
    return value === config.password ? 'guest' : null;
  }

  function mayEdit(req: IncomingMessage, bodyPassword?: string) {
    const value = req.headers['x-vc-password'] ?? bodyPassword;
    const role = roleOf(value);
    if (!role) recordAuthFailure(getRemoteIp(req));
    return role === 'admin' || role === 'owner';
  }

  function isAuthorized(req: IncomingMessage, bodyPassword?: string): boolean {
    const headerPw = req.headers['x-vc-password'];
    const pw = typeof headerPw === 'string' ? headerPw : bodyPassword;
    const ok = roleOf(pw) !== null;
    const ip = getRemoteIp(req);
    if (ok) {
      clearAuthFailure(ip);
    } else {
      recordAuthFailure(ip);
    }
    return ok;
  }

  const { httpServer, listener } = createEndpoints(security, async (req, res) => {
    if (req.headers.origin && req.headers.origin !== 'vcapp://app') {
      sendJson(res, 403, { ok: false, error: 'Доступ только из Spoke.' });
      return;
    }
    if (req.method === 'OPTIONS') {
      sendJson(res, 204, {});
      return;
    }

    try {
      const url = new URL(req.url || '/', 'https://localhost');
      if (req.method === 'GET' && isSignalPath(url.pathname, false)) {
        relayValidation(req, res, config.livekitPort);
        return;
      }
      if (url.pathname !== '/api/health' && url.pathname !== '/api/ping' && isRateLimited(getRemoteIp(req))) {
        sendJson(res, 429, { ok: false, error: 'Слишком много попыток. Подождите 5 минут.' });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          serverName: config.serverName,
          ...capabilities,
          mediaReady: livekit.online(),
          uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
          onlineCount: sessions.size,
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/ping') {
        sendJson(res, 200, { ok: true, serverTime: Date.now() });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/update/manifest') {
        const ip = getRemoteIp(req);
        if (isRateLimited(ip)) {
          sendJson(res, 429, { ok: false, error: 'Rate limited' });
          return;
        }
        if (!isAuthorized(req)) {
          sendJson(res, 401, { ok: false, error: 'Unauthorized' });
          return;
        }
        const manifestFile = path.join(baseDir, 'updates', 'manifest.json');
        const patchFile = path.join(baseDir, 'updates', 'client-patch.zip');
        if (!fs.existsSync(manifestFile) || !fs.existsSync(patchFile)) {
          sendJson(res, 200, { ok: true, available: false });
          return;
        }
        const rawManifest = fs.readFileSync(manifestFile, 'utf8').replace(/^\uFEFF/, '');
        const manifest = JSON.parse(rawManifest);
        sendJson(res, 200, { ok: true, available: true, manifest });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/update/package') {
        const ip = getRemoteIp(req);
        if (isRateLimited(ip)) {
          sendJson(res, 429, { ok: false, error: 'Rate limited' });
          return;
        }
        if (!isAuthorized(req)) {
          sendJson(res, 401, { ok: false, error: 'Unauthorized' });
          return;
        }
        const patchFile = path.join(baseDir, 'updates', 'client-patch.zip');
        if (!fs.existsSync(patchFile)) {
          sendJson(res, 404, { ok: false, error: 'Патч обновления не найден на сервере' });
          return;
        }
        const stat = fs.statSync(patchFile);
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Length': stat.size,
          'Access-Control-Allow-Origin': 'vcapp://app',
        });
        fs.createReadStream(patchFile).pipe(res);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/auth') {
        const ip = getRemoteIp(req);
        if (isRateLimited(ip)) {
          sendJson(res, 429, { ok: false, error: 'Слишком много неверных попыток. Повторите через 5 минут.' });
          return;
        }
        const body = await readJsonBody<{ password?: string; encryptedMedia?: boolean }>(req);
        if (body.encryptedMedia !== true) {
          sendJson(res, 403, { ok: false, error: 'Обновите Spoke и вставьте свежее приглашение целиком.' });
          return;
        }
        if (!isAuthorized(req, body.password)) {
          sendJson(res, 401, { ok: false, error: 'Неверный пароль сервера' });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          serverName: config.serverName,
          ...capabilities,
          mediaReady: livekit.online(),
          inviteHost: security.domain || nodeIp, lan,
          role: roleOf(req.headers['x-vc-password'] ?? body.password),
          guestPassword: config.password,
          expires: config.expires,
          rooms: getRoomsSnapshot(),
        });
        return;
      }

      if (req.method === 'POST' && (url.pathname === '/api/token' || url.pathname === '/api/voice-check')) {
        if (!livekit.online()) {
          sendJson(res, 503, { ok: false, error: 'Голосовой сервер перезапускается.' });
          return;
        }
      }

      if (req.method === 'POST' && url.pathname === '/api/voice-check') {
        const { password } = await readJsonBody<{ password?: string }>(req);
        if (!isAuthorized(req, password)) {
          sendJson(res, 401, { ok: false, error: 'Неверный пароль сервера' });
          return;
        }
        // Two short-lived participants in an isolated room. No real microphone or other users.
        const room = 'probe-' + randomUUID();
        const token = (publish: boolean) => {
          const at = new AccessToken(config.apiKey, config.apiSecret, {
            identity: publish ? 'probe-source' : 'probe-sink', ttl: '90s',
          });
          at.addGrant({ roomJoin: true, room, canPublish: publish, canSubscribe: !publish, canPublishData: false });
          return at.toJwt();
        };
        const [source, sink] = await Promise.all([token(true), token(false)]);
        sendJson(res, 200, { ok: true, ...capabilities, source, sink });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/token') {
        const ip = getRemoteIp(req);
        if (isRateLimited(ip)) {
          sendJson(res, 429, { ok: false, error: 'Слишком много неверных попыток. Повторите через 5 минут.' });
          return;
        }
        const body = await readJsonBody<{
          password?: string;
          roomId?: string;
          identity?: string;
          displayName?: string;
          encryptedMedia?: boolean;
        }>(req);
        if (body.encryptedMedia !== true) {
          sendJson(res, 403, { ok: false, error: 'Обновите клиент и вставьте полное приглашение.' });
          return;
        }

        if (!isAuthorized(req, body.password)) {
          sendJson(res, 401, { ok: false, error: 'Неверный пароль сервера' });
          return;
        }

        const roomId = (body.roomId || '').trim();
        const identity = (body.identity || '').trim();
        const displayName = (body.displayName || identity || 'Участник').trim().slice(0, 32);

        if (!roomId || !identity) {
          sendJson(res, 400, { ok: false, error: 'Не указана комната или identity' });
          return;
        }

        const roomExists = config.rooms.some((r) => r.id === roomId);
        if (!roomExists) {
          sendJson(res, 404, { ok: false, error: 'Комната не найдена' });
          return;
        }

        const at = new AccessToken(config.apiKey, config.apiSecret, {
          identity,
          name: displayName,
          ttl: '5m',
        });
        at.addGrant({
          roomJoin: true,
          room: roomId,
          canPublish: true,
          canSubscribe: true,
          canPublishData: false,
        });

        const token = await at.toJwt();
        sendJson(res, 200, {
          ok: true,
          token,
          ...capabilities,
          roomId,
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/rooms') {
        const body = await readJsonBody<{ password?: string; name?: string }>(req);
        if (!mayEdit(req, body.password)) {
          sendJson(res, 403, { ok: false, error: 'Только владелец и администратор могут создавать комнаты.' });
          return;
        }
        const name = (body.name || '').trim().slice(0, 32);
        if (!name) {
          sendJson(res, 400, { ok: false, error: 'Введите название комнаты' });
          return;
        }
        if (config.rooms.length >= 20) {
          sendJson(res, 400, { ok: false, error: 'Максимум 20 комнат' });
          return;
        }
        const newRoom: RoomDefinition = {
          id: slugifyRoomId(name),
          name,
          isDefault: false,
        };
        config.rooms.push(newRoom);
        saveConfig(configPath, config);
        broadcastState();
        console.log(`[Rooms] Создана комната "${name}" (${newRoom.id})`);
        sendJson(res, 200, { ok: true, room: newRoom, rooms: getRoomsSnapshot() });
        return;
      }

      if (req.method === 'DELETE' && url.pathname.startsWith('/api/rooms/')) {
        if (!mayEdit(req)) {
          sendJson(res, 403, { ok: false, error: 'Только владелец и администратор могут удалять комнаты.' });
          return;
        }
        const roomId = decodeURIComponent(url.pathname.slice('/api/rooms/'.length));
        const target = config.rooms.find((r) => r.id === roomId);
        if (!target) {
          sendJson(res, 404, { ok: false, error: 'Комната не найдена' });
          return;
        }
        if (target.isDefault || config.rooms.length <= 1) {
          sendJson(res, 400, { ok: false, error: 'Базовую комнату удалить нельзя' });
          return;
        }
        config.rooms = config.rooms.filter((r) => r.id !== roomId);
        saveConfig(configPath, config);
        broadcastState();
        console.log(`[Rooms] Удалена комната "${target.name}" (${roomId})`);
        sendJson(res, 200, { ok: true, rooms: getRoomsSnapshot() });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : 'Internal error' });
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  httpServer.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    const route = req.url?.split('?')[0] ?? '';
    if (req.method !== 'GET' || (req.headers.origin && req.headers.origin !== 'vcapp://app')) return socket.destroy();
    if (isSignalPath(route, true)) return relaySignal(req, socket, head, config.livekitPort);
    if (route !== '/ws') return socket.destroy();
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
  });

  const alive = new WeakSet<WebSocket>();
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.delete(ws)) ws.terminate();
      else if (ws.readyState === WebSocket.OPEN) ws.ping();
    }
    const now = Date.now();
    for (const [ip, rec] of failedAuthMap) {
      if (now > rec.blockedUntil && now - rec.firstAt > 300_000) failedAuthMap.delete(ip);
    }
  }, 15_000);

  wss.on('connection', (ws, req) => {
    const ip = getRemoteIp(req);
    if (isRateLimited(ip)) {
      ws.close(4029, 'Rate limited');
      return;
    }
    ws.on('error', () => ws.terminate());
    alive.add(ws);
    ws.on('pong', () => alive.add(ws));
    const deadline = setTimeout(() => ws.terminate(), 8000);
    ws.once('close', () => clearTimeout(deadline));
    ws.once('message', raw => {
      clearTimeout(deadline);
      let hello;
      try { hello = JSON.parse(raw.toString()); } catch { return ws.close(4001, 'Invalid login'); }
      const identity = typeof hello?.identity === 'string' ? hello.identity.trim().slice(0, 80) : '';
      const name = typeof hello?.name === 'string' ? hello.name.trim().slice(0, 32) : 'Участник';
      if (isRateLimited(ip)) return ws.close(4029, 'Rate limited');
      if (hello?.type !== 'hello' || !identity || !isAuthorized(req, hello?.password)) {
        return ws.close(4001, 'Unauthorized');
      }
      registerSession(ws, identity, name);
    });
  });

  function registerSession(ws: WebSocket, identity: string, name: string) {

    // Replace existing session with same identity if reconnecting
    const prev = sessions.get(identity);
    if (prev && prev.ws !== ws) {
      try {
        prev.ws.close(4002, 'Replaced by newer connection');
      } catch {
        // ignore
      }
    }

    const session: ClientSession = {
      ws,
      state: {
        identity,
        name,
        roomId: null,
        muted: false,
        deafened: false,
        streaming: false,
        streamTitle: null,
        avatarColor: null,
        speaking: false,
      },
    };
    sessions.set(identity, session);
    console.log(`[Lobby] Подключился: ${name} (${identity})`);
    broadcastState();

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8')) as {
          type?: string;
          roomId?: string | null;
          muted?: boolean;
          deafened?: boolean;
          streaming?: boolean;
          streamTitle?: string | null;
          avatarColor?: string | null;
          speaking?: boolean;
          name?: string;
          clientTime?: number;
        };

        if (msg.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', clientTime: msg.clientTime, serverTime: Date.now() }));
          return;
        }

        if (msg.type === 'presence') {
          const prevRoom = session.state.roomId;
          const prevStream = session.state.streaming;

          if (msg.roomId !== undefined) session.state.roomId = msg.roomId;
          if (msg.muted !== undefined) session.state.muted = Boolean(msg.muted);
          if (msg.deafened !== undefined) session.state.deafened = Boolean(msg.deafened);
          if (msg.streaming !== undefined) {
            session.state.streaming = Boolean(msg.streaming);
            if (!session.state.streaming) session.state.streamTitle = null;
          }
          if (msg.streamTitle !== undefined) {
            session.state.streamTitle =
              typeof msg.streamTitle === 'string' && msg.streamTitle.trim()
                ? msg.streamTitle.trim().slice(0, 64)
                : null;
          }
          if (msg.avatarColor !== undefined) {
            session.state.avatarColor =
              typeof msg.avatarColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(msg.avatarColor)
                ? msg.avatarColor
                : null;
          }
          if (msg.speaking !== undefined) session.state.speaking = Boolean(msg.speaking);
          if (typeof msg.name === 'string' && msg.name.trim()) {
            session.state.name = msg.name.trim().slice(0, 32);
          }

          if (prevRoom !== session.state.roomId) {
            if (session.state.roomId) {
              const roomName = config.rooms.find((r) => r.id === session.state.roomId)?.name || session.state.roomId;
              console.log(`[Voice] ${session.state.name} вошёл в "${roomName}"`);
            } else {
              console.log(`[Voice] ${session.state.name} вышел из голосовой комнаты`);
            }
          }
          if (prevStream !== session.state.streaming) {
            console.log(
              `[Stream] ${session.state.name} ${session.state.streaming ? 'начал видеодемку' : 'остановил видеодемку'}`,
            );
          }

          broadcastState();
        }
      } catch {
        // ignore malformed frames
      }
    });

    ws.on('close', () => {
      if (sessions.get(identity)?.ws === ws) {
        sessions.delete(identity);
        console.log(`[Lobby] Отключился: ${session.state.name}`);
        broadcastState();
      }
    });
  }

  // Bind only selected interfaces. Feed all sockets into the same TLS and WebSocket services.
  const binds = multi && addresses.length ? [...addresses, '127.0.0.1'] : [isPublicMode ? '0.0.0.0' : nodeIp];
  const listeners = binds.map((_, i) => i === 0 ? listener :
    createServer(socket => { listener.emit('connection', socket); }));
  await Promise.all(listeners.map((server, i) => new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.apiPort, binds[i], () => resolve());
  }))).catch(async (err) => {
    for (const server of listeners) if (server.listening) server.close();
    clearInterval(heartbeat);
    await Promise.allSettled([livekit.stop(), upnpSession?.cleanup()]);
    throw err;
  });

  const inviteString = security.invite(security.domain || nodeIp, lan);

  console.log('');
  console.log('Spoke 1.5.0 • HTTPS / WSS • Сервер запущен');
  console.log('------------------------------------------------------------');
  console.log(`  Адрес для друзей:       ${nodeIp}:${config.apiPort}`);
  console.log(`  Вход до:                ${new Date(config.expires).toLocaleString('ru-RU')}`);
  console.log(`  Приглашение для всех:   ${inviteString}`);
  if (!embedded && process.argv.includes('--owner')) console.log('  Только для владельца: ' + security.invite(security.domain || nodeIp, lan, config.owner));
  if (!embedded && process.argv.includes('--admin')) console.log('  Для администратора: ' + security.invite(security.domain || nodeIp, lan, config.admin));
  if (isPublicMode) {
    console.log(`  Запасной вход на этом ПК: ${security.invite('127.0.0.1')}`);
  }
  console.log(`  Файл настроек:          ${configPath}`);
  console.log(`  Порты: HTTPS/WSS=${config.apiPort}/TCP, ICE-TCP=${config.tcpPort}/TCP, UDP=${config.udpPort}/UDP`);
  if (security.turn) console.log(`  Резервный TURN/TLS: ${security.turn.domain}:${security.turn.port}`);
  console.log('------------------------------------------------------------');
  console.log('Если друзья не могут подключиться - запустите один раз Open-Firewall.bat от имени администратора.');
  console.log('Для остановки закройте это окно или нажмите Ctrl+C.');

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('\nОстановка сервера...');
    clearInterval(heartbeat);
    for (const s of sessions.values()) {
      try {
        s.ws.close(1001, 'Server shutting down');
      } catch {
        // ignore
      }
    }
    wss.close();
    for (const server of listeners) server.close();
    if (upnpSession) {
      console.log('[UPnP] Удаление временных правил портов...');
      await upnpSession.cleanup();
    }
    await livekit.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGHUP', () => void shutdown());
  if (process.send) {
    process.off('message', stopEarly);
    if (stopping || !process.connected) return shutdown();
    process.on('disconnect', () => void shutdown());
    process.on('message', (message) => { if (message === 'shutdown') void shutdown(); });
    process.send({ event: 'ready', port: config.apiPort, fingerprint: security.fingerprint,
      ...(embedded ? { invite: inviteString, addresses, publicMode: isPublicMode, name: config.serverName,
        ownerInvite: security.invite(security.domain || nodeIp, lan, config.owner),
        adminInvite: security.invite(security.domain || nodeIp, lan, config.admin), expires: config.expires,
        warning: !addresses.length && !isPublicMode ? 'Нет активной сети. Доступ только с этого компьютера.' :
          isPublicMode ? 'Проверьте доступ извне. Роутер и брандмауэр могут блокировать вход.' : '' } : {}) });
  }
}

main().catch((err) => {
  if (process.send && process.connected && process.argv.includes('--embedded')) {
    const message = err?.code === 'EADDRINUSE' ? 'Порт занят. Закройте другой сервер Spoke.' :
      /^(Белый IPv4|Для интернета|Выберите доступную сеть)/.test(err?.message) ? err.message : 'Не удалось запустить сервер. Проверьте сеть и закройте другие серверы Spoke.';
    return process.send({ event: 'failed', message }, () => process.exit(1));
  }
  console.error('Критическая ошибка сервера:', err);
  process.exit(1);
});
