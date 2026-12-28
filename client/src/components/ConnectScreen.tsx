import { NearbyList, ArchiveForm } from './HostTools';
import { version } from '../../package.json';
import { HostDialog } from './HostPanel';
import { SignalScene } from './SignalScene';
import { Dialog } from './Dialog';
import { initials, type Library } from './ServerRail';
import { hostKey, savedKey, sameServer } from '../servers';
import React, { useEffect, useRef, useState } from 'react';
import { Radar, FolderOpen, Activity, AlertCircle, Check, ChevronRight, ClipboardPaste, Download, Headphones, Loader2, LockKeyhole,
  Mic, MicOff, MonitorOff, HeadphoneOff, Pencil, PhoneOff, Play, Plus, Pin, Server, Settings, Settings2, Square, Star, Trash2, X } from 'lucide-react';
import { normalizeServerUrl, parseInviteString } from '../settings';
import { checkVoice } from '../network/checkVoice';
import { describeConnectionError, fallbackServers, login, ServerError, type Access, type Login } from '../network/endpoints';
import type { NearbyServer, HostStatus, SavedServer, ServerSession, TransportMode, UpdateManifest, UserSettings } from '../types';
import { Avatar } from './Avatar';
import { ProfileSettings } from './ProfileSettings';
import { encodedDataUrl } from '../imageAssets';

interface Props {
  settings: UserSettings;
  allowAutoConnectNow: boolean;
  onSavedChange: (servers: SavedServer[]) => void;
  onPreferences: (preferences: Partial<UserSettings>) => Promise<boolean>;
  onConnected: (result: Login, preferences: Partial<UserSettings>, backup: boolean) => void;
  activeSession?: ServerSession | null;
  activeCall?: {
    roomName?: string | null;
    connectionLabel: string;
    muted: boolean;
    deafened: boolean;
    onToggleMute: () => void;
    onToggleDeafen: () => void;
    onLeaveVoice: () => void;
    onStopStream?: () => void;
  };
  onReturnToServer?: () => void;
  library: Library;
  navigationError: string;
  onAddOpened: () => void;
  initialAddOpen?: boolean;
  availableUpdate?: UpdateManifest | null;
  updatingApp?: boolean;
  updateError?: string | null;
  onApplyUpdate?: () => void;
  onOpenSettings?: () => void;
}

export const ConnectScreen: React.FC<Props> = ({ settings, allowAutoConnectNow, onSavedChange, onPreferences, onConnected,
  activeSession, activeCall, onReturnToServer, library, onAddOpened, navigationError, initialAddOpen = false,
  availableUpdate, updatingApp = false, updateError, onApplyUpdate, onOpenSettings }) => {
  const { savedServers } = settings;
  const { hosts, entries, ask, context, togglePin, isPinned } = library;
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
  const [nearby,pickNearby]=useState<NearbyServer>();
  const [addMode, setAddMode] = useState<'choice' | 'join' | 'nearby' | 'restore' | null>(initialAddOpen ? 'choice' : null);
  const [hostDialog, setHostDialog] = useState<string | 'new' | null>(null);
  const [firstName, setFirstName] = useState('');
  const [nameError, setNameError] = useState('');
  const [profileOpen, setProfileOpen] = useState(!settings.displayName.trim());
  useEffect(() => {
    if (initialAddOpen) { setAddMode('choice'); onAddOpened(); }
  }, [initialAddOpen]);
  const [selected, setSelected] = useState('');
  const controller = useRef<AbortController>();
  const addressField = useRef<HTMLInputElement>(null);
  const base = normalizeServerUrl(access.address);
  const secure = base.startsWith('https://');
  const isCurrent = (address: string, fingerprint?: string) =>
    !!activeSession && sameServer({ address, fingerprint }, activeSession);

  function cancel() {
    controller.current?.abort();
    controller.current = undefined;
    setBusy(null);
    setError('');
    setNote('');
  }

  function openJoin(found?:NearbyServer) {
    cancel();
    pickNearby(found);
    const saved=found && savedServers.find(s=>s.fingerprint===found.fingerprint);
    setAccess(saved || { address: '', password: '' });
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
      setProfileOpen(true);
      return;
    }
    if (addMode==='join' && nearby && target===access) {
      if (nearby.fingerprint!==target.fingerprint) return setError('Вставьте приглашение именно на выбранный сервер.');
      const url = new URL(normalizeServerUrl(target.address));
      if (Number(url.port || 443) !== nearby.port) {
        url.hostname = nearby.address;
        url.port = String(nearby.port);
      }
      target = {...target,address:url.origin,lan:[...new Set([nearby.address,...(target.lan || '').split(',').filter(Boolean)])].slice(0,6).join(',')};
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
      if (!signal.aborted) {
        if (activeSession && sameServer(result.session, activeSession)) onReturnToServer?.();
        else onConnected(result, preferences, backup);
      }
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
    if (!activeSession && allowAutoConnectNow && settings.autoConnect && settings.displayName.trim() && settings.serverAddress && settings.password) {
      void run('connect', true);
    }
    return () => controller.current?.abort();
    // Automatic connection is evaluated only once at startup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startHost = async (host: HostStatus) => {
    setSelected('host:' + host.id);
    setError('');
    try { await window.vcAPI?.startHost({ id: host.id, resume: true }); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Не удалось запустить сервер.'); }
  };
  const useHost = (host: HostStatus) => {
    const invite = parseInviteString(host.ownerInvite || host.invite || '');
    if (!invite) return setError('Приглашение появится после запуска сервера.');
    if (isCurrent(invite.address, invite.fingerprint)) return onReturnToServer?.();
    setSelected('host:' + host.id);
    void run('connect', false, { ...invite, hostId: host.id });
  };
  const connectSaved = (server: SavedServer) => {
    if (isCurrent(server.address, server.fingerprint)) return onReturnToServer?.();
    setSelected('server:' + server.id);
    void run('connect', false, server);
  };
  const ownRows = hosts.map(host => ({ host, saved: entries.get(hostKey(host.id))?.saved }));
  const remoteRows = savedServers.filter(server => !server.hostId || !entries.get(savedKey(server))?.host);
  const pinButton = (key: string) => <button type="button" className="icon-btn server-pin" aria-pressed={isPinned(key)}
    title={isPinned(key) ? 'Убрать с панели' : 'Закрепить на панели'} onClick={() => togglePin(key)}>
    <Pin size={16} fill={isPinned(key) ? 'currentColor' : 'none'}/>
  </button>;
  const toggleFallback = (server: SavedServer) => onSavedChange(savedServers.map(item =>
    item.id === server.id ? { ...item, fallback: !item.fallback } : item));
  const closeHostDialog = () => setHostDialog(null);
  const useHostInvite = (invite: string, hostId: string) => {
    closeHostDialog();
    const parsed = parseInviteString(invite);
    if (parsed) void run('connect', false, { ...parsed, hostId });
  };
  return <>
    <section className="hub-content">
      <header className="hub-header">
        <div><h1>Серверы</h1><p>Выберите сервер или запустите свой</p></div>
        <span className="hub-version">Spoke {version}</span>
      </header>
      {availableUpdate && onApplyUpdate && (
        <div className="update-banner hub-update-banner">
          <div className="update-banner-left">
            <Download size={17} color="#a5b4fc" />
            <div>
              <strong>
                Доступно обновление Spoke ({availableUpdate.version},{' '}
                {(availableUpdate.sizeBytes / 1024 / 1024).toFixed(1)} МБ)
              </strong>
              {hosts.some(h=>h.phase==='running') && <span>При перезапуске ваши серверы остановятся.</span>}
              <span>{availableUpdate.notes || 'Установите обновление и перезапустите Spoke.'}</span>
            </div>
          </div>
          <button
            type="button"
            className="btn-primary btn-xs"
            disabled={updatingApp}
            onClick={onApplyUpdate}
          >
            {updatingApp ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
            <span>{updatingApp ? 'Обновление...' : 'Обновить и перезапустить'}</span>
          </button>
        </div>
      )}
      {updateError && <div className="error-box">Ошибка обновления: {updateError}</div>}
      <div className="hub-server-list">
        {!ownRows.length && !remoteRows.length && <div className="hub-empty">
          <SignalScene/>
          <h2>Начните со своего пространства</h2>
          <p>Подключитесь по приглашению друга или создайте сервер на этом компьютере.</p>
          <button className="btn-primary" onClick={() => setAddMode('choice')}><Plus size={17}/>Добавить сервер</button>
        </div>}
        {ownRows.length > 0 && <h2 className="hub-section">Мои серверы</h2>}
        {ownRows.map(({ host, saved }) => {
          const key = hostKey(host.id);
          const entry = entries.get(key)!;
          const working = host.phase === 'starting' || host.phase === 'stopping';
          const running = host.phase === 'running';
          return <div className={`hub-server-row server-choice ${running ? 'running' : ''} ${selected === 'host:' + host.id ? 'chosen' : ''}`} key={host.id} onContextMenu={e => context(e, key)}>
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
              {running && <button type="button" className="icon-btn hub-stop-host" title="Остановить сервер" onClick={() => ask(entry, 'stop')}><Square size={15}/></button>}
              <button type="button" className="icon-btn" title="Настройки и приглашение" onClick={() => library.edit(host.id)}><Settings2 size={17}/></button>
              {saved?.address.startsWith('https://') && <button type="button" className={`icon-btn spare ${saved.fallback ? 'marked' : ''}`}
                title={saved.fallback ? 'Убрать из резерва' : 'Использовать как резервный сервер'} aria-pressed={Boolean(saved.fallback)}
                onClick={() => toggleFallback(saved)}><Star size={16} fill={saved.fallback ? 'currentColor' : 'none'}/></button>}
              {pinButton(key)}
              <button type="button" className="icon-btn host-delete" disabled={working} title="Удалить сервер" onClick={() => ask(entry, 'delete')}><Trash2 size={16}/></button>
            </div>
          </div>;
        })}
        {remoteRows.length > 0 && <h2 className="hub-section">Добавленные серверы</h2>}
        {remoteRows.map(server => <div onContextMenu={e => context(e, savedKey(server))} className={`hub-server-row server-choice ${selected === 'server:' + server.id ? 'chosen' : ''}`} key={server.id}>
          <button type="button" className="server-pick" disabled={busy === 'connect'} onClick={() => connectSaved(server)}>
            <span className="saved-server-icon">{initials(server.label)}</span>
            <strong>{server.label}</strong><small>{server.address.replace(/^https:\/\//, '')}</small>
          </button>
          <div className="hub-row-actions">
            <button type="button" className="btn-primary btn-xs" disabled={busy === 'connect'} onClick={() => connectSaved(server)}><ChevronRight size={15}/>Войти</button>
            {server.address.startsWith('https://') && <button type="button" className={`icon-btn spare ${server.fallback ? 'marked' : ''}`}
              title={server.fallback ? 'Убрать из резерва' : 'Использовать как резервный сервер'} aria-pressed={Boolean(server.fallback)}
              onClick={() => toggleFallback(server)}><Star size={16} fill={server.fallback ? 'currentColor' : 'none'}/></button>}
            {pinButton(savedKey(server))}
            <button type="button" className="icon-btn forget" title="Забыть сервер" onClick={() => ask(entries.get(savedKey(server))!, 'forget')}><Trash2 size={15}/></button>
          </div>
        </div>)}
      </div>
      {busy === 'connect' && <div className="hub-feedback" role="status"><Loader2 size={17} className="spin"/>{note || 'Подключаюсь…'}<button className="link-btn" onClick={cancel}>Отменить</button></div>}
      {(error || navigationError) && !addMode && !hostDialog && <div className="error-box hub-error" role="alert"><AlertCircle size={16}/><span>{error || navigationError}</span></div>}
      {activeSession && activeCall && <div className="hub-active-call">
        <button type="button" className="hub-call-return" onClick={onReturnToServer}>
          <span className="hub-call-signal"><Activity size={17}/></span>
          <span><strong>{activeCall.roomName || activeSession.serverName}</strong><small>{activeCall.connectionLabel} · {activeSession.serverName}</small></span>
          <ChevronRight size={17}/>
        </button>
        {activeCall.roomName && <div className="hub-call-controls">
          {activeCall.onStopStream && <button type="button" className="btn-danger btn-xs" title="Остановить показ экрана" onClick={activeCall.onStopStream}><MonitorOff size={16}/>Стоп</button>}
          <button type="button" className={`icon-btn ${activeCall.muted ? 'danger' : ''}`} title={activeCall.muted ? 'Включить микрофон' : 'Выключить микрофон'} onClick={activeCall.onToggleMute}>{activeCall.muted ? <MicOff size={17}/> : <Mic size={17}/>}</button>
          <button type="button" className={`icon-btn ${activeCall.deafened ? 'danger' : ''}`} title={activeCall.deafened ? 'Включить звук' : 'Выключить звук'} onClick={activeCall.onToggleDeafen}>{activeCall.deafened ? <HeadphoneOff size={17}/> : <Headphones size={17}/>}</button>
          <button type="button" className="icon-btn danger" title="Отключиться от голоса" onClick={activeCall.onLeaveVoice}><PhoneOff size={17}/></button>
        </div>}
      </div>}
      <footer className="hub-footer">
        <div className="hub-footer-left">
          <button type="button" className="hub-profile" onClick={() => setProfileOpen(true)}>
            <Avatar
              person={{
                identity: settings.identity, name: settings.displayName,
                avatarColor: settings.avatarColor, status: settings.profileStatus,
              }}
              customSrc={settings.globalProfile?.avatar ? encodedDataUrl(settings.globalProfile.avatar) : null}
              session={activeSession || null} className="hub-profile-avatar" showStatus/>
            <span><strong>{settings.displayName}</strong><small>Редактировать профиль</small></span><Pencil size={15}/>
          </button>
          {onOpenSettings && (
            <button
              type="button"
              className="btn-ghost btn-xs hub-settings-btn"
              onClick={onOpenSettings}
              title="Настройки приложения"
              aria-label="Настройки приложения"
            >
              <Settings size={16}/><span>Настройки</span>
            </button>
          )}
        </div>
        <p><Server size={14}/>{activeSession ? 'Текущий сервер остаётся подключённым в хабе.' : 'Свои серверы останавливаются при полном выходе из Spoke.'}</p>
      </footer>
    </section>

    {addMode === 'choice' && <Dialog onClose={() => setAddMode(null)}>
      <section className="modal add-server-dialog">
        <header className="modal-header"><h2 id="dialog-title">Добавить сервер</h2><button className="icon-btn" onClick={() => setAddMode(null)} title="Закрыть"><X size={18}/></button></header>
        <div className="modal-body add-server-options">
          <button type="button" className="add-choice-join" onClick={()=>openJoin()}><span><ClipboardPaste size={21}/></span><strong>Подключиться по приглашению</strong><small>Вставьте ссылку от друга</small><ChevronRight size={18}/></button>
          <button type="button" className="add-choice-nearby" onClick={()=>setAddMode('nearby')}><span><Radar size={21}/></span><strong>Найти в локальной сети</strong><small>Домашняя сеть или общий Wi-Fi</small><ChevronRight size={18}/></button>
          <button type="button" className="add-choice-restore" onClick={()=>setAddMode('restore')}><span><FolderOpen size={21}/></span><strong>Восстановить сервер</strong><small>Из защищённой копии на этом ПК</small><ChevronRight size={18}/></button>
          <button type="button" className="add-choice-host" onClick={() => { setAddMode(null); setHostDialog('new'); }}><span><Server size={21}/></span><strong>Создать свой сервер</strong><small>Комнаты и участники сохранятся</small><ChevronRight size={18}/></button>
        </div>
      </section>
    </Dialog>}

    {addMode==='nearby' && <Dialog onClose={()=>setAddMode(null)}>
      <NearbyList saved={savedServers} choose={openJoin} close={()=>setAddMode(null)}/>
    </Dialog>}
    {addMode==='restore' && <Dialog onClose={()=>setAddMode(null)}>
      <section className="modal add-server-dialog">
        <header className="modal-header"><h2 id="dialog-title">Восстановить сервер</h2><button className="icon-btn" title="Закрыть" onClick={()=>setAddMode(null)}><X size={18}/></button></header>
        <div className="modal-body"><ArchiveForm close={()=>setAddMode('choice')} restored={id=>{setAddMode(null);setHostDialog(id);}}/></div>
      </section>
    </Dialog>}
    {addMode === 'join' && <Dialog onClose={() => { cancel(); setAddMode(null); }}>
      <section className="modal join-dialog">
        <header className="modal-header"><h2 id="dialog-title">Подключение к серверу</h2><button className="icon-btn" onClick={() => { cancel(); setAddMode(null); }} title="Закрыть"><X size={18}/></button></header>
        <div className="modal-body">
          {nearby && <p className="nearby-note">Выбран сервер «{nearby.name}». {nearby.fingerprint===access.fingerprint?'Доступ проверим при входе.':'Вставьте приглашение от владельца.'}</p>}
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
    {profileOpen && !settings.displayName.trim() && <Dialog onClose={() => undefined}>
      <form className="modal name-dialog welcome-name" onSubmit={async event => {
        event.preventDefault();
        if (!firstName.trim()) return;
        setProfileOpen(false);
        if (!await onPreferences({displayName: firstName.trim()})) setNameError('Не удалось сохранить имя на этом компьютере.');
      }}>
        <h2 id="dialog-title">Как вас представить?</h2>
        <p>Друзья увидят это имя в комнатах. Позже его можно изменить для каждого сервера.</p>
        <input autoFocus aria-label="Ваше имя" placeholder="Ваше имя" maxLength={32} value={firstName} onChange={e=>setFirstName(e.target.value)}/>
        <button type="submit" className="btn-primary" data-save-profile disabled={!firstName.trim()}>Продолжить</button>
      </form>
    </Dialog>}
    {nameError && <div role="alert" className="error-box">{nameError}</div>}
    {profileOpen && settings.displayName.trim() && <Dialog onClose={() => setProfileOpen(false)}>
      <section className="modal name-dialog profile-hub-dialog">
        <header className="modal-header"><div><h2 id="dialog-title">Ваш профиль</h2><p>Имя, оформление и статус для серверов Spoke</p></div>
          {settings.displayName.trim() && <button type="button" className="icon-btn" onClick={() => setProfileOpen(false)} title="Закрыть"><X size={18}/></button>}</header>
        <div className="modal-body"><ProfileSettings settings={settings} session={activeSession || null}
          onChange={onPreferences} onSaved={() => setProfileOpen(false)}/></div>
      </section>
    </Dialog>}
  </>;
};
