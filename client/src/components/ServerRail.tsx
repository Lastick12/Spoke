import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronRight, Pin, PinOff, Play, Plus, Settings2, Square, Trash2, Volume2, X } from 'lucide-react';
import type { HostStatus, SavedServer, ServerSession, UserSettings } from '../types';
import { belongsTo, hostKey, railKeys, sameServer, savedKey, serverLibrary, type ServerEntry } from '../servers';
import { profileKey } from '../profiles';
import { AssetImage } from './Avatar';
import { Dialog } from './Dialog';
import { FloatingMenu } from './FloatingMenu';
import { HostDialog, useHosts } from './HostPanel';
import { SpokeMark } from './SpokeMark';

export const initials = (label: string) => {
  const words = label.trim().split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : label.slice(0, 2) || 'SP').toUpperCase();
};

export function matchesEntry(entry: ServerEntry, session?: ServerSession | null) {
  return !!session && (entry.host && belongsTo(session, entry.host) || !!entry.saved && sameServer(entry.saved, session));
}

type Prompt = { entry: ServerEntry; action: 'stop' | 'delete' | 'forget' };

export function useServerLibrary(settings: UserSettings, update: (patch: Partial<UserSettings>) => void,
  onStopped: (host: HostStatus) => void, onSelect: (entry: ServerEntry) => void) {
  const hosts = useHosts();
  const { entries, pinned } = useMemo(() => serverLibrary(settings, hosts),
    [settings.savedServers, settings.railOrder, hosts]);
  const [menu, showMenu] = useState<{ key: string; x: number; y: number }>();
  const [editing, edit] = useState<string>();
  const [prompt, confirm] = useState<Prompt>();
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState('');
  const selected = menu && entries.get(menu.key);
  const keys = railKeys(settings);
  const isPinned = (key: string) => keys.includes(key);
  const togglePin = (key: string) => update({ railOrder: isPinned(key) ? keys.filter(k => k !== key) : [...keys, key] });
  const move = (from: string, to: string) => {
    const order = pinned.map(entry => entry.key);
    const i = order.indexOf(from), j = order.indexOf(to);
    if (i < 0 || j < 0 || i === j) return;
    order.splice(i, 1);
    order.splice(j, 0, from);
    update({ railOrder: order });
  };

  useEffect(() => {
    if (!menu) return;
    const close = () => showMenu(undefined);
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('click', close);
    window.addEventListener('keydown', escape);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', escape);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  // Link saved logins from older clients without changing their positions.
  useEffect(() => {
    if (!hosts.length) return;
    const replacements = new Map<string, string>();
    const savedServers = settings.savedServers.map(server => {
      if (server.hostId) return server;
      const host = hosts.find(item => belongsTo(server, item));
      if (!host) return server;
      replacements.set(savedKey(server), hostKey(host.id));
      return { ...server, hostId: host.id };
    });
    if (replacements.size) update({ savedServers, railOrder: [...new Set(keys.map(k => replacements.get(k) || k))] });
  }, [hosts, settings.savedServers, settings.railOrder, update]);

  const context = (e: React.MouseEvent, key: string) => {
    e.preventDefault();
    e.stopPropagation();
    showMenu({ key, x: e.clientX, y: e.clientY });
  };
  const ask = (entry: ServerEntry, action: Prompt['action']) => { fail(''); confirm({ entry, action }); };
  const close = () => { if (!busy) { confirm(undefined); fail(''); } };
  const start = async (host: HostStatus) => {
    try { return await window.vcAPI!.startHost({ id: host.id, resume: true }); }
    catch { fail('Не удалось запустить сервер. Проверьте его настройки сети.'); return undefined; }
  };

  const execute = async () => {
    if (!prompt || busy) return;
    const { entry, action } = prompt;
    const { host, saved } = entry;
    setBusy(true);
    fail('');
    try {
      if (host && action !== 'forget') {
        if (action === 'delete') await window.vcAPI!.deleteHost(host.id);
        else await window.vcAPI!.stopHost(host.id);
        onStopped(host);
      }
      if (action !== 'stop') {
        const remove = (s: SavedServer) => host ? belongsTo(s, host) : s.id === saved?.id;
        const forgotten = settings.savedServers.filter(remove);
        const serverProfiles = { ...settings.serverProfiles };
        for (const server of forgotten) delete serverProfiles[profileKey(server)];
        if (host?.fingerprint) delete serverProfiles['fp:' + host.fingerprint];
        const removedKeys = new Set([entry.key, ...forgotten.map(savedKey)]);
        const clear = forgotten.some(s => s.address === settings.serverAddress) ||
          !!(host?.fingerprint && host.fingerprint === settings.fingerprint);
        update({ savedServers: settings.savedServers.filter(s => !remove(s)), serverProfiles,
          railOrder: keys.filter(k => !removedKeys.has(k)),
          ...(clear ? { serverAddress: '', password: '', fingerprint: undefined, lan: undefined, mediaKey: undefined } : {}) });
      }
      confirm(undefined);
    } catch { fail('Действие не выполнено. Проверьте, что файлы сервера доступны, и попробуйте снова.'); }
    finally { setBusy(false); }
  };
  const index = pinned.findIndex(e => e.key === selected?.key);
  const running = selected?.host?.phase === 'running';
  const working = selected?.host?.phase === 'starting' || selected?.host?.phase === 'stopping';
  const title = prompt?.action === 'delete' ? 'Удалить сервер' : prompt?.action === 'stop' ? 'Остановить сервер' : 'Забыть сервер';
  const dialogs = <>
    {selected && menu && <FloatingMenu x={menu.x} y={menu.y} className="context-menu mod-actions room-popup server-context" onClick={() => showMenu(undefined)}>
      <strong>{selected.name}</strong>
      {(!selected.host || running) && <button onClick={() => onSelect(selected)}><ChevronRight size={15}/>Открыть сервер</button>}
      {selected.host && <>
        {running ? <button onClick={() => ask(selected, 'stop')}><Square size={14}/>Остановить сервер</button>
          : <button disabled={working} onClick={() => void start(selected.host!)}><Play size={14}/>Запустить сервер</button>}
        <button onClick={() => edit(selected.host!.id)}><Settings2 size={15}/>Настройки и приглашение</button>
      </>}
      <button onClick={() => togglePin(selected.key)}>{isPinned(selected.key) ? <><PinOff size={15}/>Убрать с панели</> : <><Pin size={15}/>Закрепить на панели</>}</button>
      {index > 0 && <button onClick={() => move(selected.key, pinned[index - 1].key)}><ArrowUp size={15}/>Переместить выше</button>}
      {index >= 0 && index < pinned.length - 1 && <button onClick={() => move(selected.key, pinned[index + 1].key)}><ArrowDown size={15}/>Переместить ниже</button>}
      <div className="menu-sep" role="separator"/>
      <button className="mod-danger" disabled={working} onClick={() => ask(selected, selected.host ? 'delete' : 'forget')}>
        <Trash2 size={15}/>{selected.host ? 'Удалить сервер' : 'Забыть сервер'}
      </button>
    </FloatingMenu>}
    {editing && <HostDialog hostId={editing} onUse={(_,id) => {
      const entry = entries.get(hostKey(id));
      if (entry) { edit(undefined); onSelect(entry); }
    }} onClose={() => edit(undefined)} onStop={async () => {
      const host = hosts.find(h => h.id === editing);
      if (host) onStopped(host);
    }}/>}
    {(prompt || error) && <Dialog onClose={close}>
      <section className="modal host-stop-dialog">
        <header className="modal-header"><h2 id="dialog-title">{prompt ? title + '?' : 'Сервер недоступен'}</h2>
          <button type="button" className="icon-btn" disabled={busy} onClick={close} title="Закрыть"><X size={18}/></button></header>
        <div className="modal-body">
          {prompt && <p>«{prompt.entry.name}». {prompt.action === 'delete'
            ? 'Сервер на этом ПК будет удалён навсегда. Участники отключатся. Комнаты, роли, приглашения и настройки этого сервера будут потеряны.'
            : prompt.action === 'stop' ? 'Все участники отключатся. Настройки и приглашения сохранятся.'
              : 'Сохранённый вход и местный профиль будут удалены с этого ПК. Для повторного входа понадобится приглашение.'}</p>}
          {error && <div role="alert" className="error-box">{error}</div>}
        </div>
        <footer className="modal-footer"><button type="button" autoFocus className="btn-ghost" disabled={busy} onClick={close}>{prompt ? 'Отмена' : 'Закрыть'}</button>
          {prompt && <button type="button" className={'btn-danger host-' + prompt.action + '-confirm'} disabled={busy} onClick={() => void execute()}>{busy ? 'Подождите…' : title}</button>}
        </footer>
      </section>
    </Dialog>}
  </>;
  return { entries, pinned, hosts, ask, edit, move, togglePin, isPinned, context, dialogs, start };
}

export type Library = ReturnType<typeof useServerLibrary>;

export function ServerRail({ library, active, voice, icon, hub, openHub, select, pending }: {
  library: Library; active: ServerSession | null; voice?: ServerSession | null; icon?: string; hub: boolean;
  openHub: (adding: boolean) => void; select: (entry: ServerEntry) => void; pending?: string;
}) {
  const { pinned, context, move } = library;
  const [dragging, drag] = useState('');
  const [over, highlight] = useState('');
  const nav = useRef<HTMLElement>(null);
  const index = hub ? -1 : pinned.findIndex(item => matchesEntry(item, active));
  const position = hub ? 0 : index < 0 ? -1 : index + 1;
  useEffect(() => {
    nav.current?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' });
  }, [position]);
  const reset = () => { drag(''); highlight(''); };
  return <nav className={'servers' + (hub ? ' hub-rail' : '')} ref={nav} aria-label="Серверы">
    <i className="rail-indicator" aria-hidden="true" style={{
      opacity: position < 0 ? 0 : 1, transform: 'translateY(' + (position > 0 ? 12 + position * 52 : 0) + 'px)',
    }}/>
    <button type="button" className="server-home hub-logo" title="Открыть хаб" aria-current={hub} onClick={() => openHub(false)}><SpokeMark/></button>
    <div className="rail-divider"/>
    {pinned.map((item, i) => {
      const { host, key, name } = item;
      const speaking = matchesEntry(item, voice);
      const isActive = !hub && i === index;
      const state = host ? host.phase === 'running' ? ' · Работает' : ' · На этом ПК' : '';
      const label = name + state + (speaking ? ' · Голос подключён' : '');
      return <button type="button" key={key} className={'rail-server' + (over === key ? i < pinned.findIndex(s => s.key === dragging) ? ' drop-above' : ' drop-below' : '')}
        aria-current={isActive} aria-busy={pending === key} draggable title={label} aria-label={label}
        onContextMenu={e => context(e, key)} onClick={() => select(item)}
        onDragStart={e => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', name); drag(key); }}
        onDragEnd={reset} onDragOver={e => {
          if (!dragging || dragging === key) return;
          e.preventDefault(); e.dataTransfer.dropEffect = 'move'; highlight(key);
        }}
        onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) highlight(''); }}
        onDrop={e => { if (dragging) { e.preventDefault(); move(dragging, key); reset(); } }}
        onKeyDown={e => {
          if (e.altKey && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
            e.preventDefault();
            const to = pinned[i + (e.key === 'ArrowDown' ? 1 : -1)];
            if (to) move(key, to.key);
          }
        }}>
        {active && matchesEntry(item, active) && icon
          ? <AssetImage session={active} token={icon} className="server-rail-icon" fallback={initials(name)}/> : initials(name)}
        {host && <i className={'hub-own-mark ' + host.phase}/>}
        {speaking && <span className="rail-voice"><Volume2 size={13} strokeWidth={2.6}/></span>}
      </button>;
    })}
    <button type="button" className="add-server hub-add" title="Добавить сервер" onClick={() => openHub(true)}><Plus size={22}/></button>
  </nav>;
}
