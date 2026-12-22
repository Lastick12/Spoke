import { useEffect, useRef, useState } from 'react';
import { CornerDownLeft, LockKeyhole, Search, Volume2, X } from 'lucide-react';
import type { ParticipantPresence, RoomInfo, ServerSession } from '../types';
import { Avatar } from './Avatar';

interface Props {
  session: ServerSession;
  rooms: RoomInfo[];
  users: ParticipantPresence[];
  query: string;
  onQuery: (value: string) => void;
  onRoom: (id: string) => void;
  onPerson: (identity: string) => void;
}

export function QuickSearch({ session, rooms, users, query, onQuery, onRoom, onPerson }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  const [index, setIndex] = useState(0);
  const term = query.trim().toLowerCase();
  const open = focused && !!term;
  const matches = (name: string) => name.toLowerCase().includes(term);
  const results = !open ? [] : [
    ...rooms.filter(r => matches(r.name) || matches(r.category || '')).map(r => ({
      id: r.id, name: r.name, person: null, detail: r.category || 'Комната', locked: !!r.allowed?.length,
    })),
    ...users.filter(u => matches(u.name)).map(u => ({
      id: u.identity, name: u.name, person: u, detail: rooms.find(r => r.id === u.roomId)?.name || 'Участник', locked: false,
    })),
  ].sort((a, b) => Number(b.name.toLowerCase().startsWith(term)) - Number(a.name.toLowerCase().startsWith(term)));
  const active = Math.min(index, results.length - 1);

  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.code !== 'KeyK' || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      setFocused(true);
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);

  useEffect(() => {
    if (open) document.getElementById('match-' + active)?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const reset = () => { setIndex(0); onQuery(''); };
  const choose = (i: number) => {
    const result = results[i];
    if (!result) return;
    reset();
    input.current?.blur();
    if (result.person) onPerson(result.id);
    else onRoom(result.id);
  };

  return <div className="quick-search">
    <Search size={16}/>
    <input ref={input} type="search" role="combobox" aria-expanded={open} aria-controls={open ? 'matches' : undefined}
      aria-activedescendant={active >= 0 ? 'match-' + active : undefined} aria-autocomplete="list"
      value={query} placeholder="Поиск" aria-label="Найти комнату или участника" aria-keyshortcuts="Control+k"
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      onChange={e => { setFocused(true); setIndex(0); onQuery(e.target.value); }}
      onKeyDown={e => {
        if (e.key === 'Escape') { e.preventDefault(); reset(); input.current?.blur(); }
        if (!open || !results.length || e.nativeEvent.isComposing) return;
        if (e.key === 'Enter') { e.preventDefault(); choose(active); }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          setIndex((active + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length);
        }
      }}/>
    {query ? <button type="button" className="icon-btn" title="Очистить поиск" onMouseDown={e => e.preventDefault()}
      onClick={() => { reset(); input.current?.focus(); }}><X size={15}/></button> : <kbd>Ctrl K</kbd>}
    {open && <div className="search-results" role="listbox" id="matches" aria-label="Результаты поиска">
      {!results.length && <p>Совпадений нет</p>}
      {results.map((r, i) => <button key={(r.person ? 'user-' : 'room-') + r.id} role="option" type="button"
        id={'match-' + i} tabIndex={-1} aria-selected={i === active}
        onMouseDown={e => e.preventDefault()} onClick={() => choose(i)}>
        {r.person ? <Avatar person={r.person} session={session} showStatus/> :
          <span className="search-room-icon">{r.locked ? <LockKeyhole size={16}/> : <Volume2 size={17}/>}</span>}
        <span><b>{r.name}</b><small>{r.detail}</small></span>
        {i === active && <CornerDownLeft size={15}/>}
      </button>)}
    </div>}
  </div>;
}
