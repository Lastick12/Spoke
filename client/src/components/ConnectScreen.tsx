import { version } from '../../package.json';
import { HostDialog, useHosts } from './HostPanel';
import { SignalScene } from './SignalScene';
import { Dialog } from './Dialog';
import React, { useEffect, useRef, useState } from 'react';
import { Activity, AlertCircle, Check, ChevronRight, ClipboardPaste, Headphones, Loader2, LockKeyhole,
  Pencil, Play, Plus, Radio, Server, Settings2, Star, Trash2, X } from 'lucide-react';
import { normalizeServerUrl, parseInviteString } from '../settings';
import { checkVoice } from '../network/checkVoice';
import { describeConnectionError, fallbackServers, login, ServerError, type Access, type Login } from '../network/endpoints';
import type { HostStatus, SavedServer, TransportMode, UserSettings } from '../types';

interface Props {
  settings: UserSettings;
  allowAutoConnectNow: boolean;
  onSavedChange: (servers: SavedServer[]) => void;
  onPreferences: (preferences: Partial<UserSettings>) => void;
  onConnected: (result: Login, preferences: Partial<UserSettings>, backup: boolean) => void;
}

function initials(label: string) {
  const words = label.trim().split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : label.slice(0, 2) || 'SP').toUpperCase();
}

export const ConnectScreen: React.FC<Props> = ({ settings, allowAutoConnectNow, onSavedChange, onPreferences, onConnected }) => {
  const { savedServers } = settings;
  const hosts = useHosts();
  const [access, setAccess] = useState<Access>({
    address: settings.serverAddress, password: settings.password, fingerprint: settings.fingerprint,
    lan: settings.lan, mediaKey: settings.mediaKey,
  });
  const [transportMode, setMode] = useState(settings.transportMode);
  const [autoConnect, setAuto] = useState(settings.autoConnect);
  const [voiceOnly, setVoiceOnly] = useState(settings.voiceOnly);
  const [busy, setBusy] = useState<'test' | 'connect' | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [addMode, setAddMode] = useState<'choice' | 'join' | null>(null);
  const [hostDialog, setHostDialog] = useState<string | 'new' | null>(null);
  const [nameOpen, setNameOpen] = useState(!settings.displayName.trim());
  const [nameDraft, setNameDraft] = useState(settings.displayName);
  const [selected, setSelected] = useState('');
  const controller = useRef<AbortController>();
  const addressField = useRef<HTMLInputElement>(null);
  const base = normalizeServerUrl(access.address);
  const secure = base.startsWith('https://');

  function cancel() {
    controller.current?.abort();
    controller.current = undefined;
    setBusy(null);
    setError('');
    setNote('');
  }

  function openJoin() {
    cancel();
    setAccess({ address: '', password: '' });
    setAddMode('join');
    setTimeout(() => addressField.current?.focus(), 0);
  }

  function changeAddress(value: string) {
    cancel();
    const invite = parseInviteString(value);
    if (invite) {
      setAccess(invite);
      return;
    }
    if (/^vcs?:\/\//i.test(value)) {
      setAccess({ address: '', password: '' });
      setError('Попросите новое приглашение и скопируйте его целиком.');
      return;
    }
    const next = normalizeServerUrl(value);
    const saved = next ? savedServers.find(server => normalizeServerUrl(server.address) === next) : undefined;
    setAccess({
      address: value, password: saved ? saved.password : base && base === next ? access.password : '',
      fingerprint: saved?.fingerprint, lan: saved?.lan, mediaKey: saved?.mediaKey, hostId: saved?.hostId,
    });
  }

  const paste = async () => {
    try {
      const value = await navigator.clipboard.readText();
      if (parseInviteString(value)) changeAddress(value);
      else setError('Скопируйте приглашение целиком.');
    } catch { setError('Вставьте приглашение в поле адреса через Ctrl+V.'); }
  };

  async function run(kind: 'test' | 'connect', startup = false, target = access) {
    cancel();
    if (kind === 'connect' && !settings.displayName.trim()) {
      setNameDraft('');
      setNameOpen(true);
      return;
    }
    if (!target.address.trim()) return setError('Вставьте приглашение или укажите адрес.');
    const targetBase = normalizeServerUrl(target.address);
    const known = savedServers.find(server => normalizeServerUrl(server.address) === targetBase);
    if (known?.fingerprint && target.fingerprint !== known.fingerprint) {
      return setError('Не удалось подтвердить, что это тот же сервер. Уточните адрес у создателя.');
    }
    const attempt = new AbortController();
    controller.current = attempt;
    const { signal } = attempt;
    setBusy(kind);
    try {
      if (kind === 'test') {
        const result = await checkVoice(target, transportMode, message => { if (!signal.aborted) setNote(message); }, signal, settings.devMode);
        if (!signal.aborted) setNote(result);
        return;
      }
      const preferences = { displayName: settings.displayName.trim(), autoConnect, transportMode, voiceOnly };
      let result: Login;
      let backup = false;
      try {
        result = await login(target, signal);
      } catch (reason) {
        if (!startup || signal.aborted || reason instanceof ServerError && reason.terminal) throw reason;
        let found: Login | undefined;
        for (const candidate of fallbackServers(savedServers, targetBase)) {
          signal.throwIfAborted();
          setNote('Проверяю резервный сервер «' + candidate.label + '»…');
          try { found = await login(candidate, signal); break; } catch { /* Try the next explicitly selected backup. */ }
        }
        if (!found) throw reason;
        result = found;
        backup = true;
      }
      if (!signal.aborted) onConnected(result, preferences, backup);
    } catch (reason) {
      if (!signal.aborted) {
        setNote('');
        setError(describeConnectionError(reason, normalizeServerUrl(target.address).startsWith('https://'), settings.devMode));
      }
    } finally {
      if (controller.current === attempt) { setBusy(null); controller.current = undefined; }
    }
  }

  useEffect(() => {
    if (allowAutoConnectNow && settings.autoConnect && settings.displayName.trim() && settings.serverAddress && settings.password) {
      void run('connect', true);
    }
    return () => controller.current?.abort();
    // Automatic connection is evaluated only once at startup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let changed = false;
    const next = savedServers.map(server => {
      if (server.hostId) return server;
      const host = hosts.find(candidate => {
        const invite = parseInviteString(candidate.ownerInvite || candidate.invite || '');
        return invite && (invite.address === normalizeServerUrl(server.address) || Boolean(server.fingerprint && invite.fingerprint === server.fingerprint));
      });
      if (!host) return server;
      changed = true;
      return { ...server, hostId: host.id };
    });
    if (changed) onSavedChange(next);
  }, [hosts, savedServers, onSavedChange]);

  const startHost = async (host: HostStatus) => {
    setSelected('host:' + host.id);
    setError('');
    try { await window.vcAPI?.startHost({ id: host.id, resume: true }); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Не удалось запустить сервер.'); }
  };
  const useHost = (host: HostStatus) => {
    const invite = parseInviteString(host.ownerInvite || host.invite || '');
    if (!invite) return setError('Приглашение появится после запуска сервера.');
    setSelected('host:' + host.id);
    void run('connect', false, { ...invite, hostId: host.id });
  };
  const connectSaved = (server: SavedServer) => {
    setSelected('server:' + server.id);
    void run('connect', false, server);
  };
  const ownRows = hosts.map(host => {
    const invite = parseInviteString(host.ownerInvite || host.invite || '');
    const saved = savedServers.find(server => server.hostId === host.id) || (invite && savedServers.find(server =>
      normalizeServerUrl(server.address) === invite.address || Boolean(server.fingerprint && server.fingerprint === invite.fingerprint)));
    return { host, saved };
  });
  const linked = new Set(ownRows.flatMap(row => row.saved ? [row.saved.id] : []));
  const remoteRows = savedServers.filter(server => !linked.has(server.id) && !hosts.some(host => host.id === server.hostId));
  const toggleFallback = (server: SavedServer) => onSavedChange(savedServers.map(item =>
    item.id === server.id ? { ...item, fallback: !item.fallback } : item));
  const forget = (server: SavedServer) => onSavedChange(savedServers.filter(item => item.id !== server.id));
  const closeHostDialog = () => setHostDialog(null);
  const useHostInvite = (invite: string, hostId: string) => {
    closeHostDialog();
    const parsed = parseInviteString(invite);
    if (parsed) void run('connect', false, { ...parsed, hostId });
  };

  return <main className="connect-shell hub-shell">
    <nav className="hub-rail" aria-label="Серверы">
      <div className="hub-logo" title={`Spoke ${version}`}><Radio size={23}/></div>
      <div className="rail-divider"/>
      {ownRows.map(({ host, saved }) => <button type="button" key={host.id} className={`${selected === 'host:' + host.id ? 'active' : ''} ${host.phase === 'running' ? 'online' : ''}`}
        title={`${host.name || 'Мой сервер'} · ${host.phase === 'running' ? 'работает' : 'на этом ПК'}`}
        onClick={() => host.phase === 'running' ? useHost(host) : host.phase === 'idle' || host.phase === 'error' ? void startHost(host) : undefined}>
        {initials(host.name || saved?.label || 'Мой сервер')}<i className="hub-own-mark"/>
      </button>)}
      {remoteRows.map(server => <button type="button" key={server.id} className={selected === 'server:' + server.id ? 'active' : ''}
        title={server.label} onClick={() => connectSaved(server)}>{initials(server.label)}</button>)}
      <button type="button" className="hub-add" title="Добавить сервер" onClick={() => { cancel(); setAddMode('choice'); }}><Plus size={23}/></button>
    </nav>

    <section className="hub-content">
      <header className="hub-header">
        <div><h1>Серверы</h1><p>Выберите сервер или запустите свой</p></div>
        <span className="hub-version">Spoke {version}</span>
      </header>
      <div className="hub-server-list">
        {!ownRows.length && !remoteRows.length && <div className="hub-empty">
          <SignalScene/>
          <h2>Начните со своего пространства</h2>
          <p>Подключитесь по приглашению друга или создайте сервер на этом компьютере.</p>
          <button className="btn-primary" onClick={() => setAddMode('choice')}><Plus size={17}/>Добавить сервер</button>
        </div>}
        {ownRows.map(({ host, saved }) => {
          const working = host.phase === 'starting' || host.phase === 'stopping';
          const running = host.phase === 'running';
          return <div className={`hub-server-row server-choice ${running ? 'running' : ''} ${selected === 'host:' + host.id ? 'chosen' : ''}`} key={host.id}>
            <button type="button" className="server-pick" disabled={working || busy === 'connect'}
              onClick={() => running ? useHost(host) : void startHost(host)}>
              <span className="saved-server-icon">{initials(host.name || saved?.label || 'Мой сервер')}<i className="hub-own-mark"/></span>
              <strong>{host.name || saved?.label || 'Мой сервер'}</strong>
              <small>{working ? host.phase === 'starting' ? 'Запускается…' : 'Останавливается…' : running ? 'Работает на этом ПК' : host.message || 'Сохранённый сервер · на этом ПК'}</small>
            </button>
            <div className="hub-row-actions">
              {running || working ? <button type="button" className="btn-primary btn-xs hub-host-action" disabled={working || busy === 'connect'} onClick={() => useHost(host)}>
                {working ? <Loader2 size={15} className="spin"/> : <ChevronRight size={15}/>}Войти
              </button> : <button type="button" className="btn-primary btn-xs hub-host-action host-resume" disabled={busy === 'connect'} onClick={() => void startHost(host)}>
                <Play size={14}/>Запустить
              </button>}
              <button type="button" className="icon-btn" title="Настройки и приглашение" onClick={() => setHostDialog(host.id)}><Settings2 size={17}/></button>
              {saved?.address.startsWith('https://') && <button type="button" className={`icon-btn spare ${saved.fallback ? 'marked' : ''}`}
                title={saved.fallback ? 'Убрать из резерва' : 'Использовать как резервный сервер'} aria-pressed={Boolean(saved.fallback)}
                onClick={() => toggleFallback(saved)}><Star size={16} fill={saved.fallback ? 'currentColor' : 'none'}/></button>}
              {saved && <button type="button" className="icon-btn forget" title="Забыть вход на этом устройстве" onClick={() => forget(saved)}><Trash2 size={15}/></button>}
            </div>
          </div>;
        })}
        {remoteRows.map(server => <div className={`hub-server-row server-choice ${selected === 'server:' + server.id ? 'chosen' : ''}`} key={server.id}>
          <button type="button" className="server-pick" disabled={busy === 'connect'} onClick={() => connectSaved(server)}>
            <span className="saved-server-icon">{initials(server.label)}</span>
            <strong>{server.label}</strong><small>{server.address.replace(/^https:\/\//, '')}</small>
          </button>
          <div className="hub-row-actions">
            <button type="button" className="btn-primary btn-xs" disabled={busy === 'connect'} onClick={() => connectSaved(server)}><ChevronRight size={15}/>Войти</button>
            {server.address.startsWith('https://') && <button type="button" className={`icon-btn spare ${server.fallback ? 'marked' : ''}`}
              title={server.fallback ? 'Убрать из резерва' : 'Использовать как резервный сервер'} aria-pressed={Boolean(server.fallback)}
              onClick={() => toggleFallback(server)}><Star size={16} fill={server.fallback ? 'currentColor' : 'none'}/></button>}
            <button type="button" className="icon-btn forget" title="Забыть сервер" onClick={() => forget(server)}><Trash2 size={15}/></button>
          </div>
        </div>)}
      </div>
      {busy === 'connect' && <div className="hub-feedback" role="status"><Loader2 size={17} className="spin"/>{note || 'Подключаюсь…'}<button className="link-btn" onClick={cancel}>Отменить</button></div>}
      {error && !addMode && !hostDialog && <div className="error-box hub-error" role="alert"><AlertCircle size={16}/><span>{error}</span></div>}
      <footer className="hub-footer">
        <button type="button" className="hub-profile" onClick={() => { setNameDraft(settings.displayName); setNameOpen(true); }}>
          <span className="hub-profile-avatar" style={{ background: settings.avatarColor }}>{initials(settings.displayName || '?')}</span>
          <span><strong>{settings.displayName}</strong><small>Имя профиля</small></span><Pencil size={15}/>
        </button>
        <p><Server size={14}/>Свои серверы останавливаются при полном выходе из Spoke.</p>
      </footer>
    </section>

    {addMode === 'choice' && <Dialog onClose={() => setAddMode(null)}>
      <section className="modal add-server-dialog">
        <header className="modal-header"><h2 id="dialog-title">Добавить сервер</h2><button className="icon-btn" onClick={() => setAddMode(null)} title="Закрыть"><X size={18}/></button></header>
        <div className="modal-body add-server-options">
          <button type="button" className="add-choice-join" onClick={openJoin}><span><ClipboardPaste size={21}/></span><strong>Подключиться по приглашению</strong><small>Вставьте ссылку от друга</small><ChevronRight size={18}/></button>
          <button type="button" className="add-choice-host" onClick={() => { setAddMode(null); setHostDialog('new'); }}><span><Server size={21}/></span><strong>Создать свой сервер</strong><small>Комнаты и участники сохранятся</small><ChevronRight size={18}/></button>
        </div>
      </section>
    </Dialog>}

    {addMode === 'join' && <Dialog onClose={() => { cancel(); setAddMode(null); }}>
      <section className="modal join-dialog">
        <header className="modal-header"><h2 id="dialog-title">Подключение к серверу</h2><button className="icon-btn" onClick={() => { cancel(); setAddMode(null); }} title="Закрыть"><X size={18}/></button></header>
        <div className="modal-body">
          <form className="connect-form" onSubmit={event => { event.preventDefault(); void run('connect'); }}>
            <div className="field">
              <div className="field-row"><label htmlFor="vc-address">Приглашение или адрес</label>
                {secure && <span className="secure-mark"><LockKeyhole size={12}/>{!settings.devMode ? 'Защищено' : access.fingerprint ? 'С отпечатком' : 'HTTPS'}</span>}</div>
              <div className="invite-input-row">
                <input type="text" id="vc-address" ref={addressField} disabled={!!busy} value={access.address}
                  placeholder="vcs://…" autoFocus onChange={event => changeAddress(event.target.value)}/>
                <button type="button" className="icon-btn" onClick={() => void paste()} disabled={!!busy} title="Вставить из буфера"><ClipboardPaste size={17}/></button>
              </div>
              {base && !secure && <small className="legacy-hint">Соединение не защищено. Входите только в доверенной сети.</small>}
            </div>
            <label className="field"><span>Пароль сервера</span>
              <input type="password" value={access.password} disabled={!!busy} placeholder="Заполнится из приглашения"
                onChange={event => { setAccess({ ...access, password: event.target.value }); setError(''); setNote(''); }}/>
            </label>
            <div className="field">
              <div className="field-row"><span>Способ связи</span><button type="button" className="link-btn voice-check" disabled={!!busy} onClick={() => void run('test')}
                title="Проверка тестового звука без доступа к микрофону"><Activity size={14}/>Проверить голос</button></div>
              <div className="segmented">
                {(['auto', 'tcp'] as TransportMode[]).map(mode => <button key={mode} type="button" disabled={!!busy}
                  className={transportMode === mode ? 'active' : ''} onClick={() => { setMode(mode); setNote(''); setError(''); }}>
                  {mode === 'auto' ? (settings.devMode ? 'Автоматически' : 'Обычный') : (settings.devMode ? 'Только TCP' : 'Резервный')}
                </button>)}
              </div>
            </div>
            <div className="join-options">
              <label className="checkbox-row"><input type="checkbox" checked={voiceOnly} disabled={!!busy} onChange={event => setVoiceOnly(event.target.checked)}/><span>Только голос</span><Headphones size={14}/></label>
              <label className="checkbox-row"><input type="checkbox" checked={autoConnect} disabled={!!busy} onChange={event => setAuto(event.target.checked)}/><span>Вход при запуске</span></label>
            </div>
            {note && <div className="join-feedback" role="status">{busy ? <Activity size={16}/> : <Check size={16}/>}{note}</div>}
            {error && <div className="error-box" role="alert"><AlertCircle size={16}/><span>{error}</span></div>}
            {busy ? <button type="button" className="btn-ghost btn-lg" onClick={cancel}><Loader2 className="spin" size={17}/>{busy === 'connect' ? 'Подключаюсь' : 'Проверяю голос'} · Отменить<X size={15}/></button>
              : <button type="submit" className="btn-primary btn-lg">Войти на сервер</button>}
          </form>
        </div>
      </section>
    </Dialog>}

    {hostDialog && <HostDialog hostId={hostDialog === 'new' ? undefined : hostDialog} onClose={closeHostDialog} onUse={useHostInvite}/>}
    {nameOpen && <Dialog onClose={() => { if (settings.displayName.trim()) setNameOpen(false); }}>
      <section className="modal name-dialog">
        <header className="modal-header"><h2 id="dialog-title">Как вас называть?</h2>{settings.displayName.trim() && <button className="icon-btn" onClick={() => setNameOpen(false)} title="Закрыть"><X size={18}/></button>}</header>
        <form className="modal-body host-form" onSubmit={event => {
          event.preventDefault();
          const displayName = nameDraft.trim();
          if (!displayName) return;
          onPreferences({ displayName });
          setNameOpen(false);
        }}>
          <p className="help-text">Это имя увидят участники серверов. Его можно изменить позже.</p>
          <label className="field"><span>Отображаемое имя</span><input type="text" value={nameDraft} maxLength={32} autoFocus
            placeholder="Ваше имя" onChange={event => setNameDraft(event.target.value)}/></label>
          <button className="btn-primary" type="submit" disabled={!nameDraft.trim()}>Продолжить</button>
        </form>
      </section>
    </Dialog>}
  </main>;
};
