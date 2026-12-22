import { useEffect, useState, type MutableRefObject } from 'react';
import type { Badge, ParticipantPresence, RoomInfo, ServerSession } from '../types';
import { asWebSocket } from './endpoints';
import { retryDelay } from './policy';

export function useLobby(
  session: ServerSession | null, wsRef: MutableRefObject<WebSocket | null>,
  announce: () => void, identity: string, name: MutableRefObject<{ displayName: string }>,
  setRooms: (rooms: RoomInfo[]) => void, setCount: (v: number) => void,
) {
  const [ownerStyle,setOwnerStyle]=useState<Badge>({id:'owner',name:'Владелец',color:'#ffcd76',rights:[],separate:true});
  const [users,setUsers]=useState<ParticipantPresence[]>([]);
  const [badges,setBadges]=useState<Badge[]>([]);
  const [move,setMove]=useState<{room:string|null}|null>(null);
  const [restart, setRestart] = useState(0);
  const [serverName, setServerName] = useState('');
  const [serverIcon, setServerIcon] = useState('');
  const [limits, setLimits] = useState({ mic: false, screen: false });
  const [connected, setConnected] = useState(false);
  const [problem, setProblem] = useState('');
  const [offlineAt, setOfflineAt] = useState<number | null>(null);

  useEffect(() => {
    setConnected(false);
    setProblem('');
    setUsers([]);setBadges([]);setMove(null);
    setServerName('');
    setServerIcon('');
    setLimits({ mic: false, screen: false });
    setOfflineAt(null);
    if (!session) return;
    let instance: number | undefined;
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
        if(code===4007){
          terminal=true;setOfflineAt(null);setProblem('Владение передано. Войдите заново по гостевой ссылке.');return;
        }
        if (code >= 4003 && code <= 4006) {
          terminal = true;
          setOfflineAt(null);
          setProblem(['Вас исключили. Можно войти снова вручную.', 'Вход на сервер заблокирован.',
            'Приглашения заменены. Попросите новую ссылку.', 'Срок приглашения истёк.'][code - 4003]);
          return;
        }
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
        if (!legacy && !session.secureRoles) ws.send(JSON.stringify({
          type: 'hello', identity, password: session.password, name: name.current.displayName,
        }));
      };
      ws.onmessage = event => {
        if (!isCurrent()) return;
        try {
          const message = JSON.parse(String(event.data));
          if(message.type==='challenge'&&session.secureRoles){
            void window.vcAPI!.prove(message.nonce+':'+(session.fingerprint||new URL(session.baseUrl).hostname)).then(proof=>{
              if(isCurrent())ws.send(JSON.stringify({type:'hello',identity,password:session.password,name:name.current.displayName,...proof}));
            }).catch(()=>ws.close(4001));
          }
          if(message.type==='ticket')session.ticket=message.ticket;
          if(message.type==='move')setMove({room:message.room});
          if (message.type === 'pong' || message.type === 'state') seen = Date.now();
          if (message.type === 'limits') setLimits({ mic: !!message.mic, screen: !!message.screen });
          if (message.type !== 'state' || !Array.isArray(message.rooms)) return;
          if (!welcomed) {
            if (instance && message.startedAt && message.startedAt !== instance) setRestart(n => n + 1);
            instance = message.startedAt;
            welcomed = true;
            failures = 0;
            setConnected(true);
            setOfflineAt(null);
            announce();
          }
          if (typeof message.serverName === 'string') setServerName(message.serverName);
          setServerIcon(typeof message.serverIcon === 'string' ? message.serverIcon : '');
          if(message.ownerStyle?.id==='owner')setOwnerStyle(prev=>JSON.stringify(prev)===JSON.stringify(message.ownerStyle)?prev:message.ownerStyle);
          if(Array.isArray(message.users))setUsers(message.users);
          if(Array.isArray(message.badges))setBadges(prev=>JSON.stringify(prev)===JSON.stringify(message.badges)?prev:message.badges);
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

  return { connected, problem, offlineAt, limits, serverName, serverIcon, restart, users, badges, move, ownerStyle };
}
