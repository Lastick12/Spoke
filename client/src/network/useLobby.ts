import { useEffect, useState, type MutableRefObject } from 'react';
import type { RoomInfo, ServerSession } from '../types';
import { asWebSocket } from './endpoints';
import { retryDelay } from './policy';

export function useLobby(
  session: ServerSession | null, wsRef: MutableRefObject<WebSocket | null>,
  announce: () => void, identity: string, name: MutableRefObject<{ displayName: string }>,
  setRooms: (rooms: RoomInfo[]) => void, setCount: (v: number) => void,
) {
  const [connected, setConnected] = useState(false);
  const [problem, setProblem] = useState('');
  const [offlineAt, setOfflineAt] = useState<number | null>(null);

  useEffect(() => {
    setConnected(false);
    setProblem('');
    setOfflineAt(null);
    if (!session) return;
    let active = true;
    let failures = 0;
    let retry: number | undefined;
    let timer: number | undefined;
    let terminal = false;
    const base = asWebSocket(session.baseUrl);
    const legacy = session.protocolVersion < 2;
    const connect = () => {
      if (!active || terminal || wsRef.current) return;
      clearTimeout(retry);
      const params = legacy ? '?' + new URLSearchParams({
        password: session.password, identity, name: name.current.displayName,
      }) : '';
      const ws = new WebSocket(base + '/ws' + params);
      wsRef.current = ws;
      let seen = Date.now();
      let welcomed = false;
      const isCurrent = () => active && wsRef.current === ws;
      const finish = (code = 0) => {
        if (!isCurrent()) return;
        wsRef.current = null;
        clearInterval(timer);
        setConnected(false);
        if (code === 4001 || code === 4002 || code === 4029) {
          terminal = true;
          setProblem(code === 4001 ? 'Пароль изменился. Войдите заново с новым приглашением.'
            : code === 4002 ? 'Эта учётная запись открыта на другом устройстве.'
              : 'Слишком много попыток. Повторите вход через 5 минут.');
          return;
        }
        setOfflineAt(prev => prev ?? Date.now());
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
        if (!legacy) ws.send(JSON.stringify({
          type: 'hello', identity, password: session.password, name: name.current.displayName,
        }));
      };
      ws.onmessage = event => {
        if (!isCurrent()) return;
        try {
          const message = JSON.parse(String(event.data));
          if (message.type === 'pong' || message.type === 'state') seen = Date.now();
          if (message.type !== 'state' || !Array.isArray(message.rooms)) return;
          if (!welcomed) {
            welcomed = true;
            failures = 0;
            setConnected(true);
            setOfflineAt(null);
            announce();
          }
          setRooms(message.rooms);
          setCount(message.onlineCount ?? 0);
        } catch { /* ignore invalid messages */ }
      };
      ws.onclose = e => finish(e.code);
    };

    const wake = () => { if (!wsRef.current) connect(); };
    window.addEventListener('online', wake);
    connect();
    return () => {
      active = false;
      window.removeEventListener('online', wake);
      clearInterval(timer);
      clearTimeout(retry);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [session, wsRef, identity, name, setRooms, setCount, announce]);

  return { connected, problem, offlineAt };
}
