import type { RoomInfo, SavedServer, ServerSession } from '../types';
import { normalizeServerUrl } from '../settings';
import { sameServer } from '../servers';

export type Access = {room?:string} & Pick<SavedServer, 'address' | 'password' | 'fingerprint' | 'lan' | 'mediaKey' | 'hostId'>;
export type Login = { session: ServerSession; rooms: RoomInfo[]; hostId?: string };

export class ServerError extends Error {
  constructor(public status: number, message: string) { super(message); }
  get terminal() { return [400, 401, 403, 404, 429].includes(this.status); }
}

export function asWebSocket(base: string) { return base.replace(/^http/, 'ws'); }

export function getRelay(value: unknown): string | null {
  return typeof value === 'string' && /^turns:[a-z0-9.-]+:\d{1,5}\?transport=tcp$/i.test(value)
    ? value.toLowerCase() : null;
}

export async function prepareEndpoint(access: Access) {
  const base = normalizeServerUrl(access.address);
  if (!base) throw new Error('Проверьте адрес. Для подключения через интернет нужен защищённый инвайт vcs://.');
  if (access.fingerprint && !base.startsWith('https://')) throw new Error('Это приглашение требует HTTPS.');
  if (base.startsWith('https://')) {
    if (access.fingerprint && !window.vcAPI?.trustEndpoint) throw new Error('Для этого приглашения нужен клиент Spoke 1.3.');
    return (await window.vcAPI?.trustEndpoint(base, access.fingerprint, access.lan)) || base;
  }
  return base;
}

export async function post(base: string, route: string, payload: object, signal?: AbortSignal) {
  const deadline = AbortSignal.timeout(7000);
  const response = await fetch(base + route, {
    method: 'POST', redirect: 'error', cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
  const result = await response.json();
  if (!response.ok || !result?.ok) {
    throw new ServerError(response.status, result?.error || 'Сервер отклонил запрос');
  }
  return result;
}

export async function login(access: Access, signal?: AbortSignal): Promise<Login> {
  const baseUrl = await prepareEndpoint(access);
  if (!access.password) throw new Error('Введите пароль сервера');
  const data = await post(baseUrl, '/api/auth', { password: access.password, encryptedMedia: !!access.mediaKey }, signal);
  if (!Array.isArray(data.rooms)) throw new Error('Сервер не вернул список комнат.');
  const secure = baseUrl.startsWith('https://');
  const protocolVersion = data.protocolVersion ?? 1;
  if (secure && protocolVersion < 2) throw new Error('Нужен сервер Spoke 1.3 с защищённым входом.');
  if ((protocolVersion >= 3 || access.mediaKey) && (!data.encryptedMedia || !access.mediaKey)) {
    throw new ServerError(403, 'Нужно новое приглашение для защищённого разговора.');
  }
  const savedAddress = normalizeServerUrl(access.address);
  const invite = new URL(savedAddress);
  const local = ['127.0.0.1', 'localhost'].includes(invite.hostname);
  if (local && secure && /^[a-z\d.-]+$/i.test(data.inviteHost || '')) invite.hostname = data.inviteHost;
  return {
    hostId: access.hostId,
    session: {
      chatVersion: data.roomChatVersion || (data.roomChat ? 1 : 0),
      baseUrl, password: access.password, serverName: data.serverName || 'Голосовой сервер',
      fingerprint: access.fingerprint, protocolVersion, turn: secure ? getRelay(data.turn) : null,
      room:access.room,secureRoles:data.secureRoles===true,management: data.management === true, mediaKey: access.mediaKey, role: data.role, guestPassword: data.guestPassword,
      savedAddress, hostId: access.hostId, inviteAddress: invite.origin, lan: data.lan ?? access.lan,
    },
    rooms: data.rooms,
  };
}

export function describeConnectionError(err: unknown, secure: boolean, devMode = false): string {
  if (err instanceof ServerError && err.message === 'Срок приглашения истёк.') return err.message;
  if (!devMode && err instanceof Error) {
    if (/отпечат|сертификат|приглашени|инвайт|HTTPS|vcs:|защищённ/i.test(err.message))
      return 'Не удалось подтвердить адрес сервера. Попросите новое приглашение и вставьте его целиком.';
    if (err.name === 'TypeError' || err.message.includes('Error invoking') || !/[а-яё]/i.test(err.message))
      return 'Не удалось подключиться. Проверьте адрес и убедитесь, что сервер запущен.';
  }
  if (err instanceof ServerError) return err.message;
  if (err instanceof Error && err.name === 'TimeoutError') return 'Сервер не ответил за 7 с. Проверьте адрес и сеть.';
  if (err instanceof TypeError && err.message.includes('fetch')) {
    return secure ? 'Нет защищённого соединения. Проверьте доступность хоста и отпечаток в свежем приглашении.'
      : 'Нет связи с сервером. Проверьте IP и подключение к локальной сети или VPN.';
  }
  return err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : 'Не удалось подключиться';
}

export function savedLogin(login: Login, saved: SavedServer[]): SavedServer[] {
  const { savedAddress: baseUrl, password, fingerprint, serverName, lan, mediaKey } = login.session;
  const previous = saved.find(s => sameServer(s, login.session) || (!!login.hostId && s.hostId === login.hostId));
  const next: SavedServer = {
    id: previous?.id || crypto.randomUUID(), hostId: login.hostId || previous?.hostId,
    label: serverName, address: baseUrl, password, fingerprint, lan, mediaKey,
    fallback: previous?.fallback && previous.fingerprint === fingerprint,
  };
  if (!previous) return [...saved, next];
  if ((Object.keys(next) as (keyof SavedServer)[]).every(k => next[k] === previous[k])) return saved;
  return saved.map(s => s === previous ? next : s);
}

export function fallbackServers(saved: SavedServer[], current: string) {
  return saved.filter(s => s.fallback && s.password && normalizeServerUrl(s.address).startsWith('https://')
    && normalizeServerUrl(s.address) !== current);
}
