import { useEffect, useSyncExternalStore, type MutableRefObject } from 'react';
import type { Badge, ParticipantPresence, RoomChatMessage, RoomInfo, UserSettings } from '../types';
import { fieldsFor, profileKey, publishProfile } from '../profiles';
import { asWebSocket, post, type Login } from './endpoints';
import { retryDelay } from './policy';

const empty = {
  ownerStyle: {id:'owner', name:'Владелец', color:'#ffcd76', rights:[], separate:true} as Badge,
  users: [] as ParticipantPresence[], badges: [] as Badge[], rooms: [] as RoomInfo[], onlineCount: 0,
  chatByRoom: {} as Record<string, RoomChatMessage[]>,
  unreadByRoom: {} as Record<string, number>,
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
  let socket: WebSocket | null = null;
  let stop: (() => void) | undefined;
  let publishing = false;
  let dirty = false;
  let abort = new AbortController();
  let openChatRoomId: string | null = null;
  const loadedChatRooms = new Set<string>();

  const setOpenChatRoom = (roomId: string | null) => {
    openChatRoomId = roomId;
    if (roomId && state.unreadByRoom[roomId]) {
      const next = { ...state.unreadByRoom };
      delete next[roomId];
      update({ unreadByRoom: next });
    }
    if (roomId && session.ticket && !loadedChatRooms.has(roomId)) {
      loadedChatRooms.add(roomId);
      void post(session.baseUrl, '/api/room-chat/history', {
        ticket: session.ticket,
        roomId,
      }).then((res: { messages?: RoomChatMessage[] }) => {
        if (!Array.isArray(res.messages)) return;
        const existing = state.chatByRoom[roomId] || [];
        const byId = new Map<string, RoomChatMessage>();
        for (const m of res.messages) byId.set(m.id, m);
        for (const m of existing) byId.set(m.id, m);
        const merged = [...byId.values()].sort((a, b) => a.time - b.time).slice(-50);
        update({ chatByRoom: { ...state.chatByRoom, [roomId]: merged } });
      }).catch(() => {
        loadedChatRooms.delete(roomId);
      });
    }
  };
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
    const base = asWebSocket(session.baseUrl);
    const legacy = session.protocolVersion < 2;
    const connect = () => {
      if (!active || terminal || socket) return;
      clearTimeout(retry);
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
        clearInterval(timer);
        session.ticket = undefined;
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
      timer = window.setInterval(() => {
        if (!isCurrent()) return;
        if (Date.now() - seen > (welcomed ? 20_000 : 10_000)) {
          finish();
          ws.close();
        } else if (welcomed && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping', clientTime: Date.now() }));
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
              if(isCurrent())ws.send(JSON.stringify({type:'hello',identity,password:session.password,name:fields().displayName,status:fields().profileStatus,...proof}));
            }).catch(()=>ws.close(4001));
          }
          if(message.type==='ticket'){
            session.ticket=message.ticket;
            loadedChatRooms.clear();
            if (openChatRoomId) setOpenChatRoom(openChatRoomId);
          }
          if (message.type === 'roomChat' && message.message?.id && message.message?.roomId) {
            const msg = message.message as RoomChatMessage;
            const prev = state.chatByRoom[msg.roomId] || [];
            if (!prev.some(item => item.id === msg.id)) {
              const nextList = [...prev, msg].slice(-50);
              const unread = openChatRoomId === msg.roomId || msg.identity === identity
                ? state.unreadByRoom
                : { ...state.unreadByRoom, [msg.roomId]: (state.unreadByRoom[msg.roomId] || 0) + 1 };
              update({
                chatByRoom: { ...state.chatByRoom, [msg.roomId]: nextList },
                unreadByRoom: unread,
              });
            }
            return;
          }
          if (message.type === 'move') update({ move: { room: message.room } });
          if (message.type === 'pong' || message.type === 'state') seen = Date.now();
          if (message.type === 'limits') update({ limits: { mic: !!message.mic, screen: !!message.screen } });
          if (message.type !== 'state' || !Array.isArray(message.rooms)) return;
          const first = !welcomed;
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
            rooms: message.rooms, onlineCount: message.onlineCount ?? 0,
          });
          if (first) void sync();
        } catch { /* ignore invalid messages */ }
      };
      ws.onclose = e => finish(e.code);
    };

    const wake = () => { if (!socket) connect(); };
    window.addEventListener('online', wake);
    connect();
    return () => {
      active = false;
      window.removeEventListener('online', wake);
      clearInterval(timer);
      clearTimeout(retry);
      abort.abort();
      socket?.close();
      socket = null;
      state = { ...state, connected: false };
      session.ticket = undefined;
    };
  }

  return {
    login, sync, setOpenChatRoom,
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
