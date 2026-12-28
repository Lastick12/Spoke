import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { archive } from './backup.js';
import { announceLan } from './discovery.js';
import fs from 'node:fs';
import { type IncomingMessage, type ServerResponse } from 'node:http';
import { moderation, superior } from './moderation.js';
import { digest, expiry, type PresenceStatus, type Role, type Restriction, type StoredProfile } from './config.js';
import { RoomChatStore, type ChatInput } from './roomChat.js';
import { readAsset, saveAsset, sweepAssets } from './assets.js';
import {rules,rights} from './roles.js';
import { randomUUID, timingSafeEqual, randomBytes, createPublicKey, verify, createHash } from 'node:crypto';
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
  traffic?: { at: number; incoming: number; outgoing: number };
  compact: boolean;
  initialInvisible?: boolean;
  transfer?:{id:string;code:string;until:number};
  ticket:string;
  voice?:string;
  lastLimits?: string;
  ip: string;
  role: Role;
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

function readJsonBody<T>(req: IncomingMessage, limit = 64 * 1024): Promise<T> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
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

async function main(): Promise<void> {
  const cli = parseCliArgs(process.argv.slice(2));
  const baseDir = path.resolve(cli.baseDir || process.env.VC_BASE_DIR || process.cwd());

  const embedded = process.argv.includes('--embedded');
  if (embedded && !process.send) throw new Error('Встроенный режим запускается из Spoke.');
  let stopping = false;
  const stopEarly = (msg: unknown) => { if (msg === 'shutdown') stopping = true; };
  if (embedded) process.on('message', stopEarly);
  const options = embedded ? await new Promise<{ name: string; password: string; renew?: boolean; resume?: boolean; discoverable?: boolean; addresses?: string[]; internet: boolean; upnp: boolean }>(
    resolve => process.once('message', resolve)) : undefined;
  if (stopping) return process.exit(0);
  const { config, configPath, created: createdHost } = loadOrCreateConfig(baseDir);
  const manualIndex = process.argv.indexOf('--networks');
  const multi = embedded || manualIndex >= 0 || process.argv.includes('--auto') ||
    (!cli.mode && !cli.ip && config.bindIp === 'auto' && !process.env.VC_BIND_IP);
  const choices = multi ? selectNetworks(options ? options.addresses :
    manualIndex >= 0 ? (process.argv[manualIndex + 1] || '').split(',') : undefined) : [];
  const addresses = choices.map(c => c.address);
  if (options) {
    if (!options.resume) {
      if (createdHost || options.name !== 'Мой сервер') config.serverName = options.name;
      if (options.renew || (options.password && !timingSafeEqual(digest(options.password),digest(config.password)))) {
        renewAccess(config, options.password || undefined);
      }
      saveConfig(configPath, config);
    }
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
    protocolVersion: 3, management: true, secureRoles:true,
    encryptedMedia: true,
    roomChat: true, roomChatVersion: 2,
    version: '1.11.0',
    turn: security.turn ? `turns:${security.turn.domain}:${security.turn.port}?transport=tcp` : null,
    tcpPort: config.tcpPort, udpPort: config.udpPort,
  };
  const chat = new RoomChatStore();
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

  let mod = moderation(config);
  const policy=rules(config);
  function admit(s:ClientSession,r:RoomDefinition){
    return policy(s.state.identity,s.role).allows(r)&&(!r.limit||s.voice===r.id||[...sessions.values()].filter(x=>x.voice===r.id).length<r.limit);
  }
  function limits(id:string,role:Role){
    const p=policy(id,role), r=mod.applies(id,role);
    return {mic:!!r?.mic||!p.can('speak'),screen:!!r?.screen||!p.can('share')};
  }
  async function syncRights(){
    const remove=new Set<string>(), update=new Set<string>();
    for(const [id,s] of sessions){
      if(!s.voice)continue;
      if(!config.rooms.some(r=>r.id===s.voice&&policy(id,s.role).allows(r))){
        remove.add(id);s.voice=undefined;s.state.roomId=null;
        s.ws.send(JSON.stringify({type:'move',room:null}));
      }else update.add(id);
    }
    if(remove.size)await mod.enforce(remove,true);
    if(update.size)await mod.enforce(update,false,limits);
  }
  function people(viewer?: ClientSession) {
    return Array.from(sessions.values()).filter(s => {
      if (!s.initialInvisible && config.profiles[s.state.identity]?.status !== 'invisible') return true;
      return s === viewer || Boolean(viewer?.state.roomId && viewer.state.roomId === s.state.roomId);
    }).map(s => {
      const r = limits(s.state.identity,s.role);
      const p=policy(s.state.identity,s.role);
      const profile=config.profiles[s.state.identity] || {};
      return { ...s.state, ...profile, avatarColor:profile.avatarColor ?? s.state.avatarColor,
        status:profile.status || 'online', badges:p.ids,rank:p.rank,role: s.role, mic: !!r?.mic, screen: !!r?.screen,
        muted: !!r?.mic || s.state.muted, streaming: !r?.screen && s.state.streaming };
    });
  }
  function getRoomsSnapshot(participants=people()) {
    return config.rooms.map((room) => ({
      ...room,
      participants: participants.filter((p) => p.roomId === room.id),
    }));
  }

  function publishSpeaker(speaker: ClientSession) {
    const {identity,speaking,roomId} = speaker.state;
    const hidden = speaker.initialInvisible || config.profiles[identity]?.status === 'invisible';
    const delta = JSON.stringify({type:'speaker',identity,speaking});
    for (const s of sessions.values()) {
      if (s.ws.readyState !== WebSocket.OPEN || (hidden && s !== speaker && (!roomId || s.state.roomId !== roomId))) continue;
      if (s.compact) s.ws.send(delta);
      else broadcastState(s);
    }
  }

  function broadcastState(only?: ClientSession): void {
    for (const session of only ? [only] : sessions.values()) {
      if (session.ws.readyState === WebSocket.OPEN) {
        const users=people(session);
        session.ws.send(JSON.stringify({ users,badges:config.badges,ownerStyle:config.ownerStyle,categories:config.categories,
          type: 'state', startedAt,
          serverName: config.serverName, serverIcon:config.serverIcon,
          rooms: session.compact ? config.rooms : getRoomsSnapshot(users), compact: session.compact,
          onlineCount: users.length, expires: config.expires,
        }));
        const r = limits(session.state.identity, session.role);
        const flags = JSON.stringify({ type: 'limits', mic: !!r?.mic, screen: !!r?.screen });
        if (flags !== session.lastLimits && (session.lastLimits || r?.mic || r?.screen)) {
          session.lastLimits = flags;
          session.ws.send(flags);
        }
      }
    }
  }

  // Brute-force protection (5 failed attempts -> 5 minute block per IP)
  const failedAuthMap = new Map<string, { count: number; blockedUntil: number; firstAt: number }>();
  const voiceCheckMap = new Map<string, { count: number; resetAt: number }>();
  const wsIpCount = new Map<string, number>();

  function getRemoteIp(req: IncomingMessage): string {
    return (req.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
  }

  function sameSecret(value: unknown, expected: string): boolean {
    if (typeof value !== 'string' || !value || value.length > 256) return false;
    return timingSafeEqual(digest(value), digest(expected));
  }

  function isVoiceCheckLimited(ip: string): boolean {
    if (ip === '127.0.0.1' || ip === '::1') return false;
    const now = Date.now();
    const rec = voiceCheckMap.get(ip);
    if (!rec || now >= rec.resetAt) {
      if (voiceCheckMap.size >= 2000) {
        const oldest = voiceCheckMap.keys().next().value;
        if (oldest) voiceCheckMap.delete(oldest);
      }
      voiceCheckMap.set(ip, { count: 1, resetAt: now + 60_000 });
      return false;
    }
    rec.count += 1;
    return rec.count > 10;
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
      if (!rec && failedAuthMap.size >= 2000) {
        const oldest = failedAuthMap.keys().next().value;
        if (oldest) failedAuthMap.delete(oldest);
      }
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

  function credential(value: unknown): Role | null {
    if (typeof value !== 'string' || !value || value.length > 256) return null;
    const hash = digest(value);
    const owner = timingSafeEqual(hash, digest(config.owner));
    const guest = timingSafeEqual(hash, digest(config.password));
    return owner && !config.ownerId ? 'owner' : guest ? 'guest' : null;
  }
  function expired(value: unknown) {
    return Boolean(config.expires && Date.now() >= config.expires && credential(value)) ||
      (typeof value === 'string' && !credential(value) && config.expired?.includes(digest(value).toString('hex')));
  }
  function roleOf(value: unknown) {
    return config.expires && Date.now() >= config.expires ? null : credential(value);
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

  let busy = false;
  function log(actor: Role, action: string, target: string) {
    config.history.unshift({ time: Date.now(), actor, action, target });
    config.history.length = Math.min(config.history.length, 100);
    saveConfig(configPath, config);
  }
  function hostChanged() {
    const host = security.domain || nodeIp;
    if (embedded && process.connected) process.send?.({ event: 'changed', name: config.serverName,
      invite: security.invite(host, lan), ownerInvite: security.invite(host, lan, config.ownerId ? config.password : config.owner),
      expires: config.expires });
  }
  async function manage(req: IncomingMessage, res: ServerResponse) {
    const b = await readJsonBody<{ password?: string; action: string; identity?: string; name?: string;
      code?:string;category?:string;ticket?:string;badge?:string;rights?:string[];color?:string;separate?:boolean;before?:string;allowed?:string[];limit?:number;bitrate?:number;icon?:string;
      room?: string; days?: 0 | 7 | 30; enabled?: boolean; blockIp?: boolean }>(req);
    const ip = getRemoteIp(req);
    const caller=[...sessions.values()].find(s=>sameSecret(b.ticket,s.ticket)&&s.ip===ip&&s.ws.readyState===WebSocket.OPEN);
    const actor=caller?.role;
    const fail = (error: string, status = 400) => sendJson(res, status, { ok: false, error });
    if(!caller||!actor){recordAuthFailure(ip);return fail('Войдите на сервер.',403);}
    const access=policy(caller.state.identity,actor);
    const needed:Record<string,string>={category:'rooms',sortCategory:'rooms',rename:'server',serverIcon:'server',badge:'roles',assign:'roles',dropBadge:'roles',sortBadge:'roles',room:'rooms',create:'rooms',delete:'rooms',access:'rooms',sort:'rooms',days:'invites',rotate:'invites',unban:'ban'};
    if(b.action!=='list'&&!access.can(needed[b.action]||b.action))return fail('Недостаточно прав.',403);
    const snapshot = () => sendJson(res, 200, { ok: true, days: config.days, expires: config.expires,
      history: access.can('journal')?config.history:[], people:people(caller),
      restrictions: (access.can("ban")||access.can("mic")||access.can("screen")?config.restrictions:[]).map(({ ip, ...r }) => ({ ...r, rank:policy(r.identity,r.role).rank, blockIp: !!ip })) });
    if (b.action === 'list') return snapshot();
    if (busy) return fail('Дождитесь завершения предыдущего действия.', 409);
    busy = true;
    try {
      const name = typeof b.name === 'string' ? b.name.trim() : '';
      const id = b.identity || '';
      if(b.action==='serverIcon'){
        if(typeof b.icon!=='string')return fail('Выберите изображение.');
        config.serverIcon=b.icon===''?undefined:saveAsset(baseDir,'server',b.icon);
        log(actor,'Изменена иконка сервера',config.serverName);
      }else if(b.action==='ownerStyle'){
        if(actor!=='owner'||!name||name.length>32||typeof b.color!=='string'||!/^#[\da-f]{6}$/i.test(b.color))return fail('Проверьте права, имя и цвет.',403);
        config.ownerStyle={id:'owner',name,color:b.color,separate:b.separate===true,rights:[],
          icon:b.icon===undefined?config.ownerStyle.icon:b.icon===''?undefined:saveAsset(baseDir,'role',b.icon)};
        log(actor,'Изменена роль владельца',name);
      }else if(b.action==='prepareTransfer'||b.action==='transfer'){
        const target=sessions.get(id);
        if(actor!=='owner'||!target||target===caller||target.role==='owner'||target.ws.readyState!==WebSocket.OPEN)return fail('Передача недоступна.',403);
        if(b.action==='prepareTransfer'){
          caller.transfer={id,code:randomUUID(),until:Date.now()+60000};
          return sendJson(res,200,{ok:true,code:caller.transfer.code});
        }
        const check=caller.transfer;
        delete caller.transfer;
        if(!check||check.id!==id||!sameSecret(b.code,check.code)||check.until<Date.now())return fail('Подтвердите передачу заново.',403);
        const next={...config,ownerId:id,owner:randomBytes(32).toString('base64url'),
          restrictions:config.restrictions.filter(r=>r.identity!==id),
          history:[{time:Date.now(),actor,action:'Передано владение',target:target.state.name+' · '+id.slice(0,8)},...config.history].slice(0,100)};
        saveConfig(configPath,next);
        Object.assign(config,next);
        const old=new Set<string>();
        for(const [key,s] of sessions)if(s.role==='owner'){
          old.add(key);s.role='guest';sessions.delete(key);s.ws.close(4007,'Transferred');
        }
        target.role='owner';
        const ticket=mod.tickets.get(id);
        if(ticket)ticket.role='owner';
        hostChanged();broadcastState();
        sendJson(res,200,{ok:true});
        await mod.enforce(old,true).catch(()=>livekit.restart());
        await syncRights().catch(()=>livekit.restart());
        return;
      }else if(b.action==='category'){
        const room=config.rooms.find(r=>r.id===b.room);
        if(!room||name.length>32)return fail('Проверьте название категории.');
        room.category=name||undefined;
        config.categories=[...new Set(config.rooms.map(r=>r.category).filter((v):v is string=>!!v))];
        log(actor,'Категория комнаты',room.name+' · '+(name||'Без категории'));
      }else if(b.action==='sortCategory'){
        const fromCat=typeof b.category==='string'?b.category.trim():'';
        const beforeCat=typeof b.before==='string'?b.before.trim():'';
        if(!fromCat||fromCat===beforeCat)return fail('Проверьте категорию.');
        const order=[...new Set(config.rooms.map(r=>r.category||''))];
        const fromIdx=order.indexOf(fromCat);
        const toIdx=order.indexOf(beforeCat);
        if(fromIdx<0||toIdx<0)return fail('Категория не найдена.');
        order.splice(fromIdx,1);
        const insertAt=order.indexOf(beforeCat);
        order.splice(insertAt,0,fromCat);
        config.rooms=order.flatMap(cat=>config.rooms.filter(r=>(r.category||'')===cat));
        config.categories=order.filter(Boolean);
        log(actor,'Порядок категорий',fromCat);
      }else if (['badge','assign','dropBadge','sortBadge'].includes(b.action)) {
        const pos=config.badges.findIndex(r=>r.id===b.badge);
        const item=config.badges[pos];
        if ((b.badge && !item) || (item && pos<=access.rank)) return fail('Роль выше ваших прав.',403);
        if (b.action==='assign') {
          const user=sessions.get(id);
          if (!item || item.id==='all'|| !user || policy(id,user.role).rank<=access.rank ||
            item.rights.some(p=>!access.can(p))) return fail('Недостаточно прав.',403);
          const ids=new Set(config.members[id]);
          if(b.enabled) ids.add(item.id); else ids.delete(item.id);
          config.members[id]=[...ids];
          log(actor,b.enabled?'Назначена роль':'Снята роль',user.state.name+' · '+item.name);
        } else if(b.action==='badge') {
          if(!name||name.length>32||!Array.isArray(b.rights)||b.rights.some(p=>!rights.includes(p)||!access.can(p))||
             (b.color && !/^#[a-fA-F0-9]{6}$/.test(b.color)) || (!item && config.badges.length>=32)) return fail('Проверьте название и права.');
          if(actor!=='owner' && (item?.id==='all'||item?.rights.some(p=>!access.can(p)))) return fail('Недостаточно прав.',403);
          const next={id:item?.id||randomUUID(),name,color:b.color||'',separate:b.separate===true,rights:[...new Set(b.rights)],
            icon:b.icon===undefined?item?.icon:b.icon===''?undefined:saveAsset(baseDir,'role',b.icon)};
          if(item) config.badges[pos]=next; else config.badges.splice(-1,0,next);
          log(actor,'Настройки роли',name);
        } else {
          if(!item||item.id==='all'||actor!=='owner') return fail('Недостаточно прав.',403);
          if(b.action==='sortBadge'){
            const to=config.badges.findIndex(r=>r.id===b.before);
            if(to<0||to===config.badges.length-1)return fail('Неверная позиция');
            config.badges.splice(pos,1);config.badges.splice(to,0,item);
          } else {
            config.badges.splice(pos,1);
            for(const k of Object.keys(config.members)) config.members[k]=config.members[k].filter(x=>x!==item.id);
            for(const room of config.rooms) if(room.allowed?.includes(item.id)){
              room.allowed=room.allowed.filter(x=>x!==item.id);
              if(!room.allowed.length)room.allowed=['closed'];
            }
          }
          log(actor,b.action==='sortBadge'?'Порядок ролей':'Удалена роль',item.name);
        }
        await syncRights();
      } else if(b.action==='create'){
        if(!name||name.length>32||config.rooms.length>=20)return fail('Проверьте название или количество комнат.');
        config.rooms.push({id:randomUUID(),name});
        log(actor,'Создана комната',name);
      } else if(['delete','sort','access'].includes(b.action)){
        const room=config.rooms.find(r=>r.id===b.room);
        if(!room)return fail('Нет комнаты');
        if(b.action==='delete'){
          if(config.rooms.length===1)return fail('Нужна хотя бы одна комната.');
          config.rooms=config.rooms.filter(r=>r!==room);
          chat.clear(room.id);
          log(actor,'Удалена комната',room.name);
          if((await mod.service.listRooms([room.id])).length)await mod.service.deleteRoom(room.id);
          for(const s of sessions.values())if(s.voice===room.id){s.voice=undefined;s.state.roomId=null;}
        }else if(b.action==='sort'){
          const to=config.rooms.findIndex(r=>r.id===b.before);
          if(to<0)return fail('Нет комнаты');
          room.category=config.rooms[to].category;
          config.rooms.splice(config.rooms.indexOf(room),1);config.rooms.splice(to,0,room);
          log(actor,'Порядок комнат',room.name);
        }else{
          if(!Number.isInteger(b.limit)||b.limit!<0||b.limit!>999||!Array.isArray(b.allowed)||b.allowed.some(x=>x!=='closed'&&!config.badges.some(r=>r.id===x)))return fail('Проверьте ограничения.');
          if(b.bitrate!==undefined && b.bitrate!==64 && b.bitrate!==96 && b.bitrate!==128)return fail('Проверьте битрейт канала.');
          room.limit=b.limit;room.allowed=b.allowed;
          if(b.bitrate!==undefined)room.bitrate=b.bitrate;
          log(actor,'Настройки комнаты',room.name+(b.bitrate?` · ${b.bitrate} кбит/с`:''));
          await syncRights();
        }
      } else if(b.action==='move'||b.action==='disconnect'){
        const s=sessions.get(id);
        if(!s||policy(id,s.role).rank<=access.rank)return fail('Недостаточно прав.',403);
        const dest=b.action==='move'?config.rooms.find(r=>r.id===b.room):undefined;
        if(b.action==='move'&&(!dest||!admit(s,dest)))return fail('Нет доступа или мест.');
        s.voice=dest?.id;s.state.roomId=null;
        await mod.enforce(new Set([id]),true);
        s.ws.send(JSON.stringify({type:'move',room:dest?.id||null}));
        log(actor,dest?'Перемещение':'Отключение от голоса',s.state.name+(dest?' → '+dest.name:''));
      } else if (b.action === 'rename' || b.action === 'room') {
        const room = config.rooms.find(r => r.id === b.room);
        if (!name || name.length > (b.action === 'room' ? 32 : 48)) return fail('Проверьте название.');
        if (b.action === 'room') {
          if (!room) return fail('Комната не найдена.');
          room.name = name;
          log(actor, 'Переименована комната', name);
        } else {
          config.serverName = name;
          log(actor, 'Изменено название сервера', name);
          hostChanged();
        }
      } else if (b.action === 'days') {
        if (b.days !== 0 && b.days !== 7 && b.days !== 30) return fail('Проверьте срок.');
        if (config.days !== b.days) {
          config.days = b.days;
          config.expires = expiry(b.days);
          log(actor, 'Срок приглашений', b.days ? b.days + ' дн.' : 'Бессрочно');
          hostChanged();
        }
      } else if (b.action === 'rotate') {
        if (actor !== 'owner') return fail('Только для владельца.', 403);
        renewAccess(config);
        log(actor, 'Заменены приглашения', config.serverName);
        for (const s of sessions.values()) s.ws.close(4005, 'Revoked');
        sessions.clear();
        mod = moderation(config);
        hostChanged();
        if (!embedded) {
          console.log('Новое приглашение: ' + security.invite(security.domain || nodeIp, lan));
          if (!config.ownerId && process.argv.includes('--owner')) console.log('Владелец: ' + security.invite(security.domain || nodeIp, lan, config.ownerId ? config.password : config.owner));

        }
        livekit.restart();
        return sendJson(res, 200, { ok: true, password: config.ownerId ? config.password : config.owner, mediaKey: config.mediaKey });
      } else {
        const s = sessions.get(id);
        const t = mod.tickets.get(id);
        const old = mod.rule(id);
        const role = s?.role ?? t?.role ?? old?.role;
        if (!role || access.rank>=policy(id,role).rank || old?.role==="owner")
          return fail('Участник недоступен или недостаточно прав.', 403);
        const entry: Restriction = { ...old, identity: id, name: s?.state.name ?? t?.name ?? old!.name, role };
        const ids = new Set([id]);
        const labels = { mic: 'Микрофон', screen: 'Показ экрана' };
        let action: string;
        switch (b.action) {
          case 'kick': action = 'Исключение'; break;
          case 'ban':
            entry.banned = true;
            if (b.blockIp === true) {
              entry.ip = s?.ip ?? t?.ip;
              if (!entry.ip) return fail('Адрес недоступен.');
              for (const [k,v] of [...sessions, ...mod.tickets])
                if (v.ip === entry.ip && !policy(k,v.role).admin && access.rank<policy(k,v.role).rank && !superior(v.role,role)) ids.add(k);
            }
            action = entry.ip ? 'Блокировка с IP' : 'Блокировка';
            break;
          case 'unban':
            delete entry.banned; delete entry.ip; action = 'Разблокировка'; break;
          case 'mic': case 'screen':
            if (typeof b.enabled !== 'boolean') return fail('Выберите действие.');
            entry[b.action] = b.enabled;
            action = labels[b.action] + (b.enabled ? ' запрещён' : ' разрешён');
            break;
          default: return fail('Неизвестное действие.');
        }
        config.restrictions = config.restrictions.filter(r => r.identity !== id);
        if (entry.banned || entry.mic || entry.screen) config.restrictions.push(entry);
        log(actor, action, entry.name);
        const remove = b.action === 'ban' || b.action === 'kick';
        if (remove) for (const key of ids) {
          sessions.get(key)?.ws.close(b.action === 'ban' ? 4004 : 4003, 'Removed');
          sessions.delete(key);
        }
        if (b.action !== 'unban') {
          try { await mod.enforce(ids, remove,limits); }
          catch { broadcastState(); return fail('Не удалось применить действие в голосовой комнате. Повторите попытку.', 503); }
        }
      }
      sweepAssets(baseDir,config);
      broadcastState();
      snapshot();
    } catch(err) {
      fail(err instanceof Error ? err.message : 'Не удалось сохранить изменения.');
    } finally { busy = false; }
  }

  async function updateProfile(req: IncomingMessage, res: ServerResponse) {
    const b = await readJsonBody<{ticket?:string;identity?:string;about?:string;customStatus?:string;
      status?:PresenceStatus;avatarColor?:string;avatar?:string;animatedAvatar?:string;banner?:string}>(req, 3 * 1024 * 1024);
    const ip = getRemoteIp(req);
    const caller=[...sessions.values()].find(s=>sameSecret(b.ticket,s.ticket)&&s.ip===ip&&s.ws.readyState===WebSocket.OPEN);
    if(!caller){recordAuthFailure(ip);return sendJson(res,403,{ok:false,error:'Войдите на сервер.'});}
    if(b.identity&&b.identity!==caller.state.identity)return sendJson(res,403,{ok:false,error:'Можно изменить только свой профиль.'});
    const id=caller.state.identity;
    const previous=config.profiles[id]||{};
    try {
      for(const [key,max] of [['about',190],['customStatus',64]] as const){
        if(b[key]!==undefined&&(typeof b[key]!=='string'||b[key]!.length>max))throw new Error(`Поле профиля должно быть короче ${max+1} символов.`);
      }
      if(b.status!==undefined&&!['online','away','dnd','invisible'].includes(b.status))throw new Error('Неизвестный статус.');
      if(b.avatarColor!==undefined&&b.avatarColor!==''&&!/^#[0-9a-fA-F]{6}$/.test(b.avatarColor))throw new Error('Некорректный цвет аватара.');
      const next:StoredProfile={...previous};
      if(b.about!==undefined){const value=b.about.trim();if(value)next.about=value;else delete next.about;}
      if(b.customStatus!==undefined){const value=b.customStatus.trim();if(value)next.customStatus=value;else delete next.customStatus;}
      if(b.status!==undefined){if(b.status==='online')delete next.status;else next.status=b.status;}
      if(b.avatarColor!==undefined){if(b.avatarColor)next.avatarColor=b.avatarColor;else delete next.avatarColor;caller.state.avatarColor=b.avatarColor||null;}
      for(const [field,kind] of [['avatar','avatar'],['animatedAvatar','gif'],['banner','banner']] as const){
        const value=b[field];
        if(value===undefined)continue;
        if(typeof value!=='string')throw new Error('Некорректное изображение.');
        if(value==='')delete next[field];else next[field]=saveAsset(baseDir,kind,value);
      }
      if(Object.keys(next).length)config.profiles[id]=next;else delete config.profiles[id];
      saveConfig(configPath,config);
      if (b.status !== undefined) caller.initialInvisible = false;
      sweepAssets(baseDir,config);
      broadcastState();
      sendJson(res,200,{ok:true,profile:next});
    }catch(err){
      sweepAssets(baseDir,config);
      sendJson(res,400,{ok:false,error:err instanceof Error?err.message:'Не удалось сохранить профиль.'});
    }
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
      const reqIp = getRemoteIp(req);
      if (url.pathname !== '/api/health' && url.pathname !== '/api/ping' && isRateLimited(reqIp)) {
        sendJson(res, 429, { ok: false, error: 'Слишком много попыток. Подождите 5 минут.' });
        return;
      }
      if (req.method === 'GET' && isSignalPath(url.pathname, false)) {
        const raw = url.searchParams.get('access_token') || req.headers.authorization?.replace(/^Bearer /i, '') || '';
        const dup = url.searchParams.getAll('access_token').length > 1 || (Boolean(req.headers.authorization) && url.searchParams.has('access_token'));
        const ok = !dup && await mod.accept(raw, reqIp).catch(() => false);
        if (!ok) {
          recordAuthFailure(reqIp);
          sendJson(res, 401, { ok: false, error: 'Unauthorized' });
          return;
        }
        relayValidation(req, res, config.livekitPort);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          serverName: config.serverName,
          ...capabilities,
          mediaReady: livekit.online(),
          uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
          onlineCount: [...sessions.values()].filter(s=>!s.initialInvisible && config.profiles[s.state.identity]?.status!=='invisible').length,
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

      if (req.method === 'GET' && url.pathname.startsWith('/api/asset/')) {
        if (!isAuthorized(req)) {
          sendJson(res, 401, { ok: false, error: 'Unauthorized' });
          return;
        }
        let assetToken: string;
        try {
          assetToken = decodeURIComponent(url.pathname.slice('/api/asset/'.length));
        } catch {
          sendJson(res, 400, { ok: false, error: 'Некорректный адрес изображения.' });
          return;
        }
        const asset = readAsset(baseDir, assetToken);
        if(!asset){sendJson(res,404,{ok:false,error:'Изображение не найдено.'});return;}
        res.writeHead(200,{
          'Content-Type':asset.type,'Content-Length':asset.size,
          'Cache-Control':'private, max-age=31536000, immutable',
          'X-Content-Type-Options':'nosniff','Access-Control-Allow-Origin':'vcapp://app',
        });
        fs.createReadStream(asset.file).pipe(res);
        return;
      }

      const chatRoute = /^\/api\/room-chat(?:\/(history|image|reaction|delete))?$/.exec(url.pathname);
      if (req.method === 'POST' && chatRoute) {
        const route = chatRoute[1] || 'send';
        const ip = getRemoteIp(req);
        const b = await readJsonBody<ChatInput>(req, route === 'send' ? 512 * 1024 : 4096);
        const caller = [...sessions.values()].find(s => s.ip === ip && sameSecret(b.ticket,s.ticket) && s.ws.readyState === WebSocket.OPEN);
        if (!caller) { sendJson(res,403,{ok:false,error:'Войдите на сервер.'}); return; }
        const room = config.rooms.find(r => r.id === b.roomId);
        const deny = () => sendJson(res,403,{ok:false,error:'Чат доступен только участникам звонка.'});
        if (!room || caller.voice !== room.id) { deny(); return; }
        const {identity} = caller.state;
        if (!chat.allow(identity, route === 'history' || route === 'image')) {
          sendJson(res,429,{ok:false,error:'Подождите несколько секунд и повторите.'}); return;
        }
        // A reservation or an open lobby alone does not grant access to chat.
        const members = await mod.service.listParticipants(room.id).catch(() => null);
        if (!members) { sendJson(res,503,{ok:false,error:'Связь с комнатой восстанавливается.'}); return; }
        const here = new Set(members.map(p=>p.identity));
        const active = (s: ClientSession) => s.voice === room.id && here.has(s.state.identity)
          && s.ws.readyState === WebSocket.OPEN && policy(s.state.identity,s.role).allows(room);
        if (!config.rooms.includes(room) || sessions.get(identity) !== caller || !active(caller)) { deny(); return; }
        const rights = policy(identity, caller.role);
        const canDelete = (author:string) => {
          const role = sessions.get(author)?.role ?? (author === config.ownerId ? 'owner' : 'guest');
          return rights.can('messages') && rights.rank < policy(author, role).rank;
        };
        const result = chat.run(route, room.id, {identity,name:caller.state.name,canDelete}, b, event => {
          const payload = JSON.stringify(event);
          for (const s of sessions.values()) if (active(s)) s.ws.send(payload);
        });
        sendJson(res,result.status,result.body);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/profile') {
        await updateProfile(req,res);
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/manage') {
        await manage(req, res);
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
        if (expired(req.headers['x-vc-password'] ?? body.password)) {
          sendJson(res, 403, { ok: false, error: 'Срок приглашения истёк.' });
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
        const ip = getRemoteIp(req);
        if (isVoiceCheckLimited(ip)) {
          sendJson(res, 429, { ok: false, error: 'Слишком много проверок. Повторите через минуту.' });
          return;
        }
        const { password } = await readJsonBody<{ password?: string }>(req);
        if (expired(req.headers['x-vc-password'] ?? password)) {
          sendJson(res, 403, { ok: false, error: 'Срок приглашения истёк.' });
          return;
        }
        if (!isAuthorized(req, password)) {
          sendJson(res, 401, { ok: false, error: 'Неверный пароль сервера' });
          return;
        }
        if (mod.blocked('', ip, 'guest')) {
          sendJson(res, 403, { ok: false, error: 'Вход с этого адреса запрещён.' });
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
          ticket?:string;
          roomId?: string;
          identity?: string;
          displayName?: string;
          encryptedMedia?: boolean;
        }>(req);
        if (body.encryptedMedia !== true) {
          sendJson(res, 403, { ok: false, error: 'Обновите клиент и вставьте полное приглашение.' });
          return;
        }

        if (expired(req.headers['x-vc-password'] ?? body.password)) {
          sendJson(res, 403, { ok: false, error: 'Срок приглашения истёк.' });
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

        const role = config.ownerId===identity?'owner':roleOf(req.headers['x-vc-password'] ?? body.password)!;
        const current = sessions.get(identity);
        const dest=config.rooms.find(r=>r.id===roomId);
        if (!current||!sameSecret(body.ticket,current.ticket)||!dest||!admit(current,dest)){
          sendJson(res,403,{ok:false,error:'Нет доступа к комнате или все места заняты.'});return;
        }
        if (identity.length > 80 || mod.blocked(identity, ip, role) ||
            (current && (current.role !== role || current.ip !== ip)) ||
            (mod.tickets.has(identity) && superior(mod.tickets.get(identity)!.role, role))) {
          sendJson(res, 403, { ok: false, error: 'Вход для этого участника запрещён.' }); return;
        }
        if(current.voice&&current.voice!==roomId){
          await mod.enforce(new Set([identity]),true);
          if(sessions.get(identity)!==current||!admit(current,dest)||!config.rooms.includes(dest)){
            sendJson(res,403,{ok:false,error:'Комната недоступна.'});return;
          }
        }
        current.voice=roomId;
        const roomExists = config.rooms.some((r) => r.id === roomId);
        if (!roomExists) {
          sendJson(res, 404, { ok: false, error: 'Комната не найдена' });
          return;
        }

        const at = new AccessToken(config.apiKey, config.apiSecret, {
          identity,
          name: displayName,
          ttl: '5m', metadata: mod.issue(identity, displayName, ip, role, roomId),
        });
        at.addGrant({
          roomJoin: true,
          room: roomId,
          ...mod.permissions(limits(identity,role)),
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

      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      if (err instanceof Error && err.message === 'Body too large') {
        sendJson(res, 413, { ok: false, error: 'Слишком большой запрос.' });
        return;
      }
      if (err instanceof Error && err.message === 'Invalid JSON') {
        sendJson(res, 400, { ok: false, error: 'Некорректный формат запроса.' });
        return;
      }
      console.error('[HTTP] Internal error:', err);
      sendJson(res, 500, { ok: false, error: 'Внутренняя ошибка сервера.' });
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  httpServer.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    const route = req.url?.split('?')[0] ?? '';
    const ip = getRemoteIp(req);
    if (req.method !== 'GET' || (req.headers.origin && req.headers.origin !== 'vcapp://app') || isRateLimited(ip)) return socket.destroy();
    if (isSignalPath(route, true)) {
      let url: URL;
      try { url = new URL('https://localhost' + req.url); } catch { return socket.destroy(); }
      const raw = url.searchParams.get('access_token') || req.headers.authorization?.replace(/^Bearer /i, '') || '';
      const gate = mod;
      if (url.searchParams.getAll('access_token').length > 1 || (req.headers.authorization && url.searchParams.has('access_token'))) return socket.destroy();
      void gate.accept(raw, ip).then(ok => {
        if (ok && gate === mod && !socket.destroyed) relaySignal(req, socket, head, config.livekitPort);
        else socket.destroy();
      }).catch(() => socket.destroy());
      return;
    }
    if (route !== '/ws') return socket.destroy();
    const isLocal = ip === '127.0.0.1' || ip === '::1';
    if (wss.clients.size >= 64 || (!isLocal && (wsIpCount.get(ip) ?? 0) >= 8)) return socket.destroy();
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
  });

  const alive = new WeakSet<WebSocket>();
  const heartbeat = setInterval(() => {
    for (const [id,t] of mod.tickets) {
      if (!sessions.has(id) && Date.now() - t.lastSeen > 15 * 60_000) mod.tickets.delete(id);
    }
    for (const ws of wss.clients) {
      if (!alive.delete(ws)) ws.terminate();
      else if (ws.readyState === WebSocket.OPEN) ws.ping();
    }
    const now = Date.now();
    for (const [ip, rec] of failedAuthMap) {
      if (now > rec.blockedUntil && now - rec.firstAt > 300_000) failedAuthMap.delete(ip);
    }
    for (const [ip, rec] of voiceCheckMap) {
      if (now >= rec.resetAt) voiceCheckMap.delete(ip);
    }
  }, 15_000);

  wss.on('connection', (ws, req) => {
    const ip = getRemoteIp(req);
    const isLocal = ip === '127.0.0.1' || ip === '::1';
    if (!isLocal) {
      wsIpCount.set(ip, (wsIpCount.get(ip) ?? 0) + 1);
      ws.once('close', () => {
        const next = (wsIpCount.get(ip) ?? 1) - 1;
        if (next <= 0) wsIpCount.delete(ip);
        else wsIpCount.set(ip, next);
      });
    }
    if (isRateLimited(ip)) {
      ws.close(4029, 'Rate limited');
      return;
    }
    ws.on('error', () => ws.terminate());
    alive.add(ws);
    ws.on('pong', () => alive.add(ws));
    const nonce=randomBytes(32).toString('hex');
    ws.send(JSON.stringify({type:'challenge',nonce}));
    const deadline = setTimeout(() => ws.terminate(), 8000);
    ws.once('close', () => clearTimeout(deadline));
    ws.once('message', raw => {
      clearTimeout(deadline);
      let hello;
      try { hello = JSON.parse(raw.toString()); } catch { return ws.close(4001, 'Invalid login'); }
      const identity = typeof hello?.identity === 'string' ? hello.identity.trim().slice(0, 80) : '';
      const name = typeof hello?.name === 'string' ? hello.name.trim().slice(0, 32) : 'Участник';
      if (isRateLimited(ip)) return ws.close(4029, 'Rate limited');
      if (expired(hello?.password)) return ws.close(4006, 'Expired');
      if (hello?.type !== 'hello' || !identity || !isAuthorized(req, hello?.password)) {
        return ws.close(4001, 'Unauthorized');
      }
      try{
        const pub=Buffer.from(hello.pub,'base64');
        const key=createPublicKey({key:pub,format:'der',type:'spki'});
        if(key.asymmetricKeyType!=='ed25519'||createHash('sha256').update(pub).digest('hex')!==identity||
          !verify(null,Buffer.from('Spoke/1.7/'+nonce+':'+(security.fingerprint||security.domain)),key,Buffer.from(hello.proof,'base64')))throw Error();
      }catch{return ws.close(4001,'Upgrade required');}
      const role = config.ownerId===identity?'owner':roleOf(req.headers['x-vc-password'] ?? hello.password)!;
      const prior = sessions.get(identity) ?? mod.tickets.get(identity);
      if (mod.blocked(identity,ip,role) || (prior && superior(prior.role,role))) return ws.close(4004,'Blocked');
      registerSession(ws, identity, name, role, ip, hello.status === 'invisible', hello.compact === true);
    });
  });

  function registerSession(ws: WebSocket, identity: string, name: string, role: Role, ip: string, initialInvisible: boolean, compact: boolean) {

    // Replace existing session with same identity if reconnecting
    const prev = sessions.get(identity);
    if (prev && prev.ws !== ws) {
      try {
        prev.ws.close(4002, 'Replaced by newer connection');
      } catch {
        // ignore
      }
    }

    const session: ClientSession = { role, ip, initialInvisible, compact, ticket:randomUUID(),voice:prev?.voice,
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
    ws.send(JSON.stringify({type:'ticket',ticket:session.ticket,roomChatVersion:2,loadStats:embedded}));
    // Voice can survive an independent coordinator reconnect. Reconcile only
    // a known membership confirmed by the media server.
    const resume = mod.tickets.get(identity);
    const previousRoom = resume?.room;
    if (!session.voice && previousRoom && resume) {
      void mod.service.getParticipant(previousRoom,identity).then(p => {
        if (sessions.get(identity) !== session || session.voice || mod.tickets.get(identity) !== resume ||
            p.metadata !== resume.id || !config.rooms.some(r=>r.id===previousRoom && policy(identity,role).allows(r))) return;
        session.voice = previousRoom;
        session.state.roomId = previousRoom;
        broadcastState();
      }).catch(() => {});
    }
    console.log(`[Lobby] Подключился: ${name} (${identity})`);
    broadcastState();

    let presenceWindow = Date.now();
    let presenceCount = 0;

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
          upload?: number;
          download?: number;
        };

        if (msg.type === 'ping') {
          if (embedded && session.voice && typeof msg.upload === 'number' && typeof msg.download === 'number'
              && [msg.upload,msg.download].every(n => Number.isInteger(n) && n >= 0 && n <= 200_000)) {
            session.traffic = {at:Date.now(), incoming:msg.upload, outgoing:msg.download};
          }
          ws.send(JSON.stringify({ type: 'pong', clientTime: msg.clientTime, serverTime: Date.now() }));
          return;
        }

        if (msg.type === 'presence') {
          const now = Date.now();
          if (now - presenceWindow >= 1000) {
            presenceWindow = now;
            presenceCount = 1;
          } else {
            presenceCount += 1;
            if (presenceCount > 25) return;
          }
          const before = {...session.state};
          const prevRoom = session.state.roomId;
          const prevStream = session.state.streaming;

          if (msg.roomId===null || msg.roomId===session.voice)session.state.roomId=msg.roomId??null;
          if(msg.roomId===null && prevRoom && session.voice===prevRoom){session.voice=undefined;mod.tickets.delete(identity);}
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

          const changed = (Object.keys(before) as (keyof ParticipantState)[]).filter(k=>before[k]!==session.state[k]);
          if (changed.length === 1 && changed[0] === 'speaking') {
            publishSpeaker(session);
          } else if (changed.length) broadcastState();
        }
      } catch {
        // ignore malformed frames
      }
    });

    ws.on('close', () => {
      if (sessions.get(identity)?.ws === ws) {
        const ticket = mod.tickets.get(identity);
        if (ticket) ticket.lastSeen = Date.now();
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

  const discoverable = options ? options.discoverable : process.argv.includes('--discoverable');
  const stopDiscovery = discoverable ? await announceLan(binds.includes('0.0.0.0') ? selectNetworks().map(n=>n.address) : binds,
    () => ({name:config.serverName, port:config.apiPort, fingerprint:security.fingerprint})) : undefined;
  if (discoverable && !stopDiscovery) console.warn('Поиск по локальной сети недоступен.');
  const inviteString = security.invite(security.domain || nodeIp, lan);

  console.log('');
  console.log('Spoke 1.8.4 • HTTPS / WSS • Сервер запущен');
  console.log('------------------------------------------------------------');
  console.log(`  Адрес для друзей:       ${nodeIp}:${config.apiPort}`);
  console.log(`  Вход до:                ${config.expires ? new Date(config.expires).toLocaleString('ru-RU') : 'бессрочно'}`);
  console.log(`  Приглашение для всех:   ${inviteString}`);
  if (!embedded && !config.ownerId && process.argv.includes('--owner')) console.log('  Только для владельца: ' + security.invite(security.domain || nodeIp, lan, config.ownerId ? config.password : config.owner));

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
    stopDiscovery?.();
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
    let cpu = process.cpuUsage(), measured = performance.now();
    process.on('message', (message) => {
      if (message === 'shutdown') return void shutdown();
      if (message !== 'stats' || !embedded || shuttingDown) return;
      const used = process.cpuUsage(cpu), now = performance.now();
      const load = Math.round((used.user + used.system) / Math.max(1,now - measured) / 10) / 10;
      cpu = process.cpuUsage();
      measured = now;
      const voice = [...sessions.values()].filter(s=>s.voice);
      const samples = voice.flatMap(s=>s.traffic && Date.now()-s.traffic.at < 12500 ? [s.traffic] : []);
      process.send?.({event:'stats',stats:{
        users:sessions.size, rooms:new Set(voice.map(s=>s.voice)).size, inVoice:voice.length,
        streams:voice.filter(s=>s.state.streaming).length, uptime:Math.floor((Date.now()-startedAt)/1000),
        cpu:load, memory:Math.round(process.memoryUsage.rss()/1048576), samples:samples.length,
        incoming:samples.reduce((n,t)=>n+t.incoming,0), outgoing:samples.reduce((n,t)=>n+t.outgoing,0),
      }});
    });
    process.send({ event: 'ready', port: config.apiPort, fingerprint: security.fingerprint,
      ...(embedded ? { invite: inviteString, addresses, publicMode: isPublicMode, name: config.serverName,
        ownerInvite: security.invite(security.domain || nodeIp, lan, config.ownerId ? config.password : config.owner),
        expires: config.expires,
        warning: discoverable && !stopDiscovery ? 'Поиск недоступен. Проверьте подключение к локальной сети.' :
          !addresses.length && !isPublicMode ? 'Нет активной сети. Доступ только с этого компьютера.' :
          isPublicMode ? 'Проверьте доступ извне. Роутер и брандмауэр могут блокировать вход.' : '' } : {}) });
  }
}

if (!isMainThread && workerData?.type === 'spoke-archive') {
  try { parentPort!.postMessage(archive(workerData)); }
  catch { parentPort!.postMessage({ok:false}); }
} else main().catch((err) => {
  if (process.send && process.connected && process.argv.includes('--embedded')) {
    const message = err?.code === 'EADDRINUSE' ? 'Порт занят. Закройте другой сервер Spoke.' :
      /^(Белый IPv4|Для интернета|Выберите доступную сеть)/.test(err?.message) ? err.message : 'Не удалось запустить сервер. Проверьте сеть и закройте другие серверы Spoke.';
    return process.send({ event: 'failed', message }, () => process.exit(1));
  }
  console.error('Критическая ошибка сервера:', err);
  process.exit(1);
});
