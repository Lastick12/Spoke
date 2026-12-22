import { version } from '../../package.json';
import { HostPanel } from './HostPanel';
import { SignalScene } from './SignalScene';
import React, { useEffect, useRef, useState } from 'react';
import { Activity, AlertCircle, Check, ClipboardPaste, Headphones, Loader2, LockKeyhole,
  Plus, Radio, Star, Trash2, X } from 'lucide-react';
import { normalizeServerUrl, parseInviteString } from '../settings';
import { checkVoice } from '../network/checkVoice';
import { describeConnectionError, fallbackServers, login, ServerError, type Access, type Login } from '../network/endpoints';
import type { SavedServer, TransportMode, UserSettings } from '../types';

interface Props {
  settings: UserSettings;
  allowAutoConnectNow: boolean;
  onSavedChange: (servers: SavedServer[]) => void;
  onConnected: (result: Login, preferences: Partial<UserSettings>, backup: boolean) => void;
}

export const ConnectScreen: React.FC<Props> = ({ settings, allowAutoConnectNow, onSavedChange, onConnected }) => {
  const { savedServers } = settings;
  const [displayName, setDisplayName] = useState(settings.displayName);
  const [access, setAccess] = useState<Access>({
    address: settings.serverAddress, password: settings.password, fingerprint: settings.fingerprint, lan: settings.lan, mediaKey: settings.mediaKey,
  });
  const [transportMode, setMode] = useState(settings.transportMode);
  const [autoConnect, setAuto] = useState(settings.autoConnect);
  const [voiceOnly, setVoiceOnly] = useState(settings.voiceOnly);
  const [busy, setBusy] = useState<'test' | 'connect' | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const controller = useRef<AbortController>();
  const addressField = useRef<HTMLInputElement>(null);
  const base = normalizeServerUrl(access.address);
  const secure = base.startsWith('https://');
  const current = savedServers.find(s => base && normalizeServerUrl(s.address) === base);

  function cancel() {
    controller.current?.abort();
    controller.current = undefined;
    setBusy(null);
    setError('');
    setNote('');
  }

  function select(entry?: SavedServer) {
    cancel();
    setAccess(entry ? { address: entry.address, password: entry.password, fingerprint: entry.fingerprint, lan: entry.lan, mediaKey: entry.mediaKey }
      : { address: '', password: '' });
    if (!entry) addressField.current?.focus();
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
    const saved = next && savedServers.find(s => normalizeServerUrl(s.address) === next);
    setAccess({
      address: value, password: saved ? saved.password : base && base === next ? access.password : '',
      fingerprint: saved ? saved.fingerprint : undefined, lan: saved ? saved.lan : undefined, mediaKey: saved ? saved.mediaKey : undefined,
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
    if (kind === 'connect' && !displayName.trim()) return setError('Введите имя.');
    if (!target.address.trim()) return setError('Вставьте приглашение или укажите адрес.');
    const known = savedServers.find(s => normalizeServerUrl(s.address) === normalizeServerUrl(target.address));
    if (known?.fingerprint && target.fingerprint !== known.fingerprint) {
      return setError('Не удалось подтвердить, что это тот же сервер. Уточните адрес у создателя.');
    }
    const attempt = new AbortController();
    controller.current = attempt;
    const { signal } = attempt;
    setBusy(kind);
    try {
      if (kind === 'test') {
        const result = await checkVoice(access, transportMode, msg => { if (!signal.aborted) setNote(msg); }, signal, settings.devMode);
        if (!signal.aborted) setNote(result);
        return;
      }
      const preferences = { displayName: displayName.trim(), autoConnect, transportMode, voiceOnly };
      let result: Login;
      let backup = false;
      try {
        result = await login(target, signal);
      } catch (reason) {
        if (!startup || signal.aborted || reason instanceof ServerError && reason.terminal) throw reason;
        let found: Login | undefined;
        for (const candidate of fallbackServers(savedServers, base)) {
          signal.throwIfAborted();
          setNote('Проверяю резервный сервер «' + candidate.label + '»…');
          try { found = await login(candidate, signal); break; } catch { /* try next opted-in host */ }
        }
        if (!found) throw reason;
        result = found;
        backup = true;
      }
      if (!signal.aborted) onConnected(result, preferences, backup);
    } catch (e) {
      if (!signal.aborted) {
        setNote('');
        setError(describeConnectionError(e, secure, settings.devMode));
      }
    } finally {
      if (controller.current === attempt) { setBusy(null); controller.current = undefined; }
    }
  }

  useEffect(() => {
    if (allowAutoConnectNow && autoConnect && displayName.trim() && access.address && access.password) {
      void run('connect', true);
    }
    return () => controller.current?.abort();
    // Only on startup. Subsequent changes are explicit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <main className="connect-shell">
      <div className="join-panel">
        <aside className="server-library">
          <div className="join-brand"><span><Radio size={25} /></span>Spoke <small>{version}</small></div>
          <HostPanel disabled={!!busy} onUse={value => {
            const own = parseInviteString(value);
            if (!own) return setError('Не удалось открыть приглашение.');
            setAccess(own);
            if (displayName.trim()) void run('connect', false, own);
            else setNote('Укажите имя и войдите на сервер.');
          }}/>
          <div className="library-title"><span>Мои серверы</span>
            <button type="button" className="icon-btn" onClick={() => select()} title="Новое подключение"><Plus size={17} /></button>
          </div>
          <div className="library-list">
            {!savedServers.length && <div className="library-empty">
              <SignalScene/>
              <p>Здесь появятся серверы, к которым вы подключитесь.</p>
            </div>}
            {savedServers.map(s => (
              <div key={s.id} className={`server-choice ${current?.id === s.id ? 'chosen' : ''}`}>
                <button className="server-pick" type="button" onClick={() => select(s)} title={s.address}>
                  <span className="saved-server-icon" aria-hidden="true">{s.label.slice(0, 2).toUpperCase()}</span>
                  <strong>{s.label}</strong><small>{s.address.replace(/^https?:\/\//, '')}</small>
                </button>
                {s.address.startsWith('https://') && (
                  <button type="button" className={`icon-btn spare ${s.fallback ? 'marked' : ''}`}
                    title={s.fallback ? 'Убрать из резерва' : 'Использовать как резервный сервер'}
                    aria-pressed={Boolean(s.fallback)}
                    onClick={() => onSavedChange(savedServers.map(v => v.id === s.id ? { ...v, fallback: !v.fallback } : v))}>
                    <Star size={15} fill={s.fallback ? 'currentColor' : 'none'} />
                  </button>
                )}
                <button type="button" className="icon-btn forget" title="Забыть сервер" onClick={() => {
                  if (current?.id === s.id) select();
                  onSavedChange(savedServers.filter(v => v.id !== s.id));
                }}><Trash2 size={14} /></button>
              </div>
            ))}
          </div>
          <div className="library-note"><Star size={15} />
            <p>Отметьте резервный сервер звёздочкой. При обрыве связи Spoke перейдёт на него с выключенным микрофоном.</p>
          </div>
        </aside>
        <section className="join-content">
          <div className="join-title">
            <h1>Подключение</h1>
            <button type="button" className="btn-ghost btn-xs" onClick={paste} disabled={!!busy}>
              <ClipboardPaste size={15} /> Вставить приглашение
            </button>
          </div>
          <form className="connect-form" onSubmit={e => { e.preventDefault(); void run('connect'); }}>
            <label className="field">
              <span>Отображаемое имя</span>
              <input type="text" value={displayName} disabled={!!busy} maxLength={32} placeholder="Как вас будут видеть друзья"
                autoFocus onChange={e => setDisplayName(e.target.value)} />
            </label>
            <div className="field">
              <div className="field-row">
                <label htmlFor="vc-address">Адрес сервера</label>
                {secure && <span className="secure-mark"><LockKeyhole size={12} />{!settings.devMode ? 'Защищено' : access.fingerprint ? 'С отпечатком' : 'HTTPS'}</span>}
              </div>
              <input type="text" id="vc-address" ref={addressField} disabled={!!busy} value={access.address}
                placeholder="Вставьте приглашение или адрес" onChange={e => changeAddress(e.target.value)} />
              {base && !secure && <small className="legacy-hint">Соединение не защищено. Входите только в доверенной сети.</small>}
            </div>
            <label className="field">
              <span>Пароль сервера</span>
              <input type="password" value={access.password} disabled={!!busy} placeholder="Из приглашения хоста"
                onChange={e => { setAccess({ ...access, password: e.target.value }); setError(''); setNote(''); }} />
            </label>
            <div className="field">
              <div className="field-row">
                <span>Способ связи</span>
                <button type="button" className="link-btn" disabled={!!busy} onClick={() => void run('test')}
                  title="Проверка передачи тестового звука без доступа к микрофону"><Activity size={14} /> Проверить голос</button>
              </div>
              <div className="segmented">
                {(['auto', 'tcp'] as TransportMode[]).map(mode => <button key={mode} type="button" disabled={!!busy}
                  className={transportMode === mode ? 'active' : ''} onClick={() => { setMode(mode); setNote(''); setError(''); }}>
                  {mode === 'auto'
                    ? (settings.devMode ? 'Автоматически' : 'Обычный')
                    : (settings.devMode ? 'Только TCP' : 'Резервный')}
                </button>)}
              </div>
            </div>
            <div className="join-options">
              <label className="checkbox-row"><input type="checkbox" checked={voiceOnly} disabled={!!busy}
                onChange={e => setVoiceOnly(e.target.checked)} /><span>Только голос</span><Headphones size={14} /></label>
              <label className="checkbox-row"><input type="checkbox" checked={autoConnect} disabled={!!busy}
                onChange={e => setAuto(e.target.checked)} /><span>Вход при запуске</span></label>
            </div>
            {note && <div className="join-feedback" role="status">{busy ? <Activity size={16} /> : <Check size={16} />}{note}</div>}
            {error && <div className="error-box" role="alert"><AlertCircle size={16} /><span>{error}</span></div>}
            {busy ? <button type="button" className="btn-ghost btn-lg" onClick={cancel}>
              <Loader2 className="spin" size={17} />{busy === 'connect' ? 'Подключаюсь' : 'Проверяю голос'} · Отменить<X size={15} />
            </button> : <button type="submit" className="btn-primary btn-lg">
              Войти на сервер
            </button>}
          </form>
        </section>
      </div>
    </main>
  );
};
