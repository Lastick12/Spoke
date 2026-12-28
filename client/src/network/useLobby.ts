import { roomFeed, emptyFeed } from './roomFeed';
import { useEffect, useSyncExternalStore, type MutableRefObject } from 'react';
import type { Badge, ParticipantPresence, RoomInfo, UserSettings } from '../types';
import { fieldsFor, profileKey, publishProfile } from '../profiles';
import { asWebSocket, prepareEndpoint, type Login } from './endpoints';
import { retryDelay } from './policy';

const empty = {
  ownerStyle: {id:'owner', name:'Владелец', color:'#ffcd76', rights:[], separate:true} as Badge,
  users: [] as ParticipantPresence[], badges: [] as Badge[], rooms: [] as RoomInfo[], onlineCount: 0,
  feed: emptyFeed,
  move: null as { room: string | null } | null,
  restart: 0, serverName: '', serverIcon: '', limits: { mic: false, screen: false },
  connected: false, problem: '', offlineAt: null as number | null,
};
const idle = () => () => {};
const snapshot = () => empty;

export type Lobby = ReturnType<typeof createLobby>;

// Both the visible server and the call can subscribe to the same coordinator.
// Moving between them must not replace the identity, ticket or media session.
export function createLobby(login: Login, settings: MutableRefObject<UserSettings>,
  announce: (ws: WebSocket, login: Login) => void, warn: (message: string) => void) {
  const { session } = login;
  const { identity } = settings.current;
  const key = profileKey(session);
  const fields = () => fieldsFor(settings.current, key);
  let state = { ...empty, rooms: login.rooms };
  const listeners = new Set<() => void>();
  const update = (patch: Partial<typeof state>) => {
    state = { ...state, ...patch };
    listeners.forEach(fn => fn());
  };
  let loadStats = false;
  let traffic: {upload:number;download:number;at:number} | undefined;
  let socket: WebSocket | null = null;
  let stop: (() => void) | undefined;
  let publishing = false;
  let dirty = false;
  let abort = new AbortController();
  const feed = roomFeed(session, identity, value => update({feed:value}));
  const sync = async () => {
    if (!state.connected || socket?.readyState !== WebSocket.OPEN) return;
    announce(socket, login);
    // Older clients could keep images only on the server. Leave those alone
    // until the user actually saves a local profile.
    if (!session.ticket || (!settings.current.globalProfile && !settings.current.serverProfiles?.[key])) return;
    dirty = true;
    if (publishing) return;
    publishing = true;
    try {
      while (dirty && state.connected && !abort.signal.aborted) {
        dirty = false;
        const self = state.users.find(p => p.identity === identity);
        if (!self) break;
        try {
          await publishProfile(session, fields(), self, abort.signal);
        } catch {
          if (!abort.signal.aborted) warn('Не удалось обновить профиль на сервере «' + session.serverName + '».');
        }
      }
    } finally { publishing = false; }
  };

  function start() {
    if (abort.signal.aborted) abort = new AbortController();
    let instance: number | undefined;
    let active = true;
    let failures = 0;
    let retry: number | undefined;
    let timer: number | undefined;
    let terminal = false;
    let selecting = false;
    let checkWake: (() => void) | undefined;
    let grace: number | undefined;
    const legacy = session.protocolVersion < 2;
    const connect = async () => {
      if (!active || terminal || socket || selecting) return;
      clearTimeout(retry);
      if (failures && session.savedAddress.startsWith('https://')) {
        selecting = true;
        try {
          const url = await prepareEndpoint({ ...session, address: session.savedAddress });
          if (!active) return;
          session.baseUrl = url;
        } catch {
          if (active) retry = window.setTimeout(connect, retryDelay(failures++));
          return;
        } finally { selecting = false; }
      }
      const base = asWebSocket(session.baseUrl);
      const params = legacy ? '?' + new URLSearchParams({
        password: session.password, identity, name: fields().displayName,
      }) : '';
      const ws = new WebSocket(base + '/ws' + params);
      socket = ws;
      let seen = Date.now();
      let welcomed = false;
      const isCurrent = () => active && socket === ws;
      const finish = (code = 0) => {
        if (!isCurrent()) return;
        socket = null;
        clearTimeout(grace);
        checkWake = undefined;
        clearInterval(timer);
        session.ticket = undefined;
        feed.reset();
        update({ connected: false });
        if(code===4007){
          terminal = true;
          update({ offlineAt: null, problem: 'Владение передано. Войдите заново по гостевой ссылке.' });
          return;
        }
        if (code >= 4003 && code <= 4006) {
          terminal = true;
          update({ offlineAt: null, problem: ['Вас исключили. Можно войти снова вручную.', 'Вход на сервер заблокирован.',
            'Приглашения заменены. Попросите новую ссылку.', 'Срок приглашения истёк.'][code - 4003] });
          return;
        }
        if (code === 4001 || code === 4002 || code === 4029) {
          terminal = true;
          update({ offlineAt: null, problem: code === 4001 ? 'Пароль изменился. Войдите заново с новым приглашением.'
            : code === 4002 ? 'Эта учётная запись открыта на другом устройстве.'
              : 'Слишком много попыток. Повторите вход через 5 минут.' });
          return;
        }
        update({ offlineAt: state.offlineAt ?? Date.now() });
        // Windows can report "offline" while LAN or a private tunnel is still available.
        retry = window.setTimeout(connect, retryDelay(failures++));
      };
      checkWake = () => {
        if (!isCurrent() || !welcomed || ws.readyState !== WebSocket.OPEN) return;
        clearTimeout(grace);
        seen = Date.now();
        ws.send(JSON.stringify({ type: 'ping', clientTime: seen }));
        grace = window.setTimeout(() => { if (isCurrent()) { finish(); ws.close(); } }, 3500);
      };
      timer = window.setInterval(() => {
        if (!isCurrent()) return;
        if (Date.now() - seen > (welcomed ? 20_000 : 10_000)) {
          finish();
          ws.close();
        } else if (welcomed && ws.readyState === WebSocket.OPEN) {
          const rate = loadStats && traffic && Date.now()-traffic.at < 5000 ? {upload:traffic.upload,download:traffic.download} : {};
          ws.send(JSON.stringify({ type:'ping', clientTime: Date.now(), ...rate }));
        }
      }, 5000);
      ws.onopen = () => {
        if (!isCurrent()) return ws.close();
        if (!legacy && !session.secureRoles) ws.send(JSON.stringify({
          type: 'hello', identity, password: session.password, name: fields().displayName,
        }));
      };
      ws.onmessage = event => {
        if (!isCurrent()) return;
        try {
          const message = JSON.parse(String(event.data));
          if(message.type==='challenge'&&session.secureRoles){
            void window.vcAPI!.prove(message.nonce+':'+(session.fingerprint || new URL(session.savedAddress).hostname)).then(proof=>{
              if(isCurrent())ws.send(JSON.stringify({type:'hello',compact:true,identity,password:session.password,name:fields().displayName,status:fields().profileStatus,...proof}));
            }).catch(()=>ws.close(4001));
          }
          if(message.type==='ticket'){
            session.ticket=message.ticket;
            loadStats = message.loadStats === true;
            session.chatVersion = message.roomChatVersion ?? 0;
            feed.reset();
          }
          if (['roomChat','chatChanged','chatDeleted'].includes(message.type)) {
            feed.receive(message);
            return;
          }
          if (message.type === 'speaker') {
            const change = (p:ParticipantPresence) => p.identity === message.identity ? {...p,speaking:!!message.speaking} : p;
            update({users:state.users.map(change),rooms:state.rooms.map(r =>
              r.participants.some(p=>p.identity===message.identity) ? {...r,participants:r.participants.map(change)} : r)});
            return;
          }
          if (message.type === 'move') update({ move: { room: message.room } });
          if (message.type === 'pong' || message.type === 'state') { seen = Date.now(); clearTimeout(grace); }
          if (message.type === 'limits') update({ limits: { mic: !!message.mic, screen: !!message.screen } });
          if (message.type !== 'state' || !Array.isArray(message.rooms)) return;
          const first = !welcomed;
          const previousRoom = state.users.find(p=>p.identity===identity)?.roomId;
          const restarted = first && instance && message.startedAt && message.startedAt !== instance;
          instance = message.startedAt;
          welcomed = true;
          failures = 0;
          update({
            connected: true, offlineAt: null, restart: state.restart + (restarted ? 1 : 0),
            serverName: typeof message.serverName === 'string' ? message.serverName : '',
            serverIcon: typeof message.serverIcon === 'string' ? message.serverIcon : '',
            ...(message.ownerStyle?.id === 'owner' && JSON.stringify(state.ownerStyle) !== JSON.stringify(message.ownerStyle)
              ? { ownerStyle: message.ownerStyle } : {}),
            ...(Array.isArray(message.badges) && JSON.stringify(state.badges) !== JSON.stringify(message.badges)
              ? { badges: message.badges } : {}),
            users: Array.isArray(message.users) ? message.users : [],
            rooms: message.compact ? message.rooms.map((r:RoomInfo)=>({...r,
              participants: message.users.filter((p:ParticipantPresence)=>p.roomId===r.id)})) : message.rooms, onlineCount: message.onlineCount ?? 0,
          });
          if (first) void sync();
          const myRoom = state.users.find(p=>p.identity===identity)?.roomId;
          if (myRoom && (first || previousRoom !== myRoom)) void feed.history();
        } catch { /* ignore invalid messages */ }
      };
      ws.onclose = e => finish(e.code);
    };

    const wake = () => { if (!socket) void connect(); else checkWake?.(); };
    const offWake = window.vcAPI?.onWake?.(wake);
    window.addEventListener('online', wake);
    connect();
    return () => {
      active = false;
      offWake?.();
      clearTimeout(grace);
      window.removeEventListener('online', wake);
      clearInterval(timer);
      clearTimeout(retry);
      abort.abort();
      socket?.close();
      socket = null;
      feed.reset();
      state = { ...state, connected: false };
      session.ticket = undefined;
    };
  }

  return {
    login, sync, feed,
    measure(upload:number,download:number) { traffic = {upload, download, at:Date.now()}; },
    get socket() { return socket; },
    snapshot: () => state,
    subscribe(fn: () => void) {
      listeners.add(fn);
      stop ??= start();
      return () => {
        listeners.delete(fn);
        // React unsubscribes before attaching the new slot in the same commit.
        queueMicrotask(() => {
          if (!listeners.size) { stop?.(); stop = undefined; }
        });
      };
    },
  };
}

export function useLobby(lobby: Lobby | null) {
  return useSyncExternalStore(lobby?.subscribe ?? idle, lobby?.snapshot ?? snapshot);
}

export function useProfileSync(view: Lobby | null, call: Lobby | null, settings: UserSettings) {
  useEffect(() => {
    void view?.sync();
    if (call !== view) void call?.sync();
    // Connection changes are handled at welcome, only profile edits need another sync.
  }, [settings.displayName, settings.profileStatus, settings.globalProfile, settings.serverProfiles, settings.avatarColor]);
}
