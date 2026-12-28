import type { RoomChatMessage, ServerSession } from '../types';
import { post } from './endpoints';

export const emptyFeed = { messages: [] as RoomChatMessage[], unread: 0, historyError:false };
type ChatEvent = { type: string; message?: RoomChatMessage; roomId?: string; id?: string };

// Only the active voice room owns a feed. History is scoped to one ticket and
// cannot resurrect deleted messages or leak into another call after a restart.
export function roomFeed(session:ServerSession, self:string, notify:(next:typeof emptyFeed)=>void) {
  let room: string | null = null;
  let visible = false;
  let state = emptyFeed;
  let loaded = false;
  let request: AbortController | null = null;
  const removed = new Set<string>();
  const emit = (next:typeof emptyFeed) => { state = next; notify(state); };
  function reset() {
    request?.abort();
    request = null;
    loaded = false;
    removed.clear();
    if (state !== emptyFeed) emit(emptyFeed);
  }
  async function history() {
    if (!room || !visible || loaded || request || !session.ticket || session.chatVersion !== 2) return;
    const pending = request = new AbortController();
    try {
      const result = await post(session.baseUrl, '/api/room-chat/history',
        {roomId: room, ticket:session.ticket}, pending.signal);
      if (pending.signal.aborted || !Array.isArray(result.messages)) return;
      const all = new Map<string,RoomChatMessage>();
      for (const m of [...result.messages,...state.messages])
        if (m.roomId === room && !removed.has(m.id)) all.set(m.id,m);
      loaded = true;
      emit({...state,historyError:false,messages:[...all.values()].sort((a,b)=>a.time-b.time).slice(-50)});
    } catch {
      if (!pending.signal.aborted) emit({...state,historyError:true});
    } finally { if (pending === request) { request = null; removed.clear(); } }
  }
  function show(id:string|null, open:boolean) {
    if (room !== id) { reset(); room=id; }
    visible = open;
    if (open && state.unread) emit({...state,unread:0});
    void history();
  }
  function receive(event: ChatEvent) {
    if (!room || session.chatVersion !== 2) return;
    if (event.type === 'chatDeleted' && room === event.roomId && event.id) {
      if (request) removed.add(event.id);
      const messages = state.messages.filter(m=>m.id !== event.id);
      emit({...state,messages,unread:Math.min(messages.length,state.unread)});
      return;
    }
    const m = event.message;
    if (!m?.id || m.roomId !== room) return;
    const prev = state.messages;
    const exists = prev.some(item=>item.id === m.id);
    if (!exists && event.type === 'chatChanged' && !request) return;
    const messages = exists ? prev.map(item=>item.id === m.id ? m : item) : [...prev,m].slice(-50);
    const unread = !exists && !visible && m.identity !== self && event.type === 'roomChat'
      ? Math.min(50,state.unread + 1) : state.unread;
    emit({...state,messages,unread});
  }
  return {show,receive,reset,history};
}
