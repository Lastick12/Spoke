import { MicrophoneProfiles, SettingsSearch } from './SettingsSearch';
import { Dialog } from './Dialog';
import React, { useEffect, useState } from 'react';
import { X, Mic, Headphones, Wifi, Keyboard, Volume2, SlidersHorizontal, Sparkles, UserRound, Palette, Bell, Download, Loader2, RefreshCw } from 'lucide-react';
import type { ActiveDenoiserStatus } from '../audio/micPipeline';
import type { DenoiserEngine, NetDiagnostics, ServerSession, UpdateManifest, UserSettings } from '../types';
import { ProfileSettings } from './ProfileSettings';
import { AppearanceSettings } from './AppearanceSettings';
import { NotificationSettings } from './NotificationSettings';

interface SettingsModalProps {
  settings: UserSettings;
  networkFirst: boolean;
  session: ServerSession | null;
  lobbyConnected: boolean;
  voiceSession: ServerSession | null;
  backupCount: number;
  micLevel: number; // 0..100
  activeDenoiser: ActiveDenoiserStatus;
  micTestEnabled: boolean;
  micTestError: string | null;
  netStats: NetDiagnostics;
  onToggleMicTest: (enabled: boolean) => void;
  onChange: (patch: Partial<UserSettings>) => Promise<boolean>;
  onClose: () => void;
  availableUpdate?: UpdateManifest | null;
  updatingApp?: boolean;
  checkingUpdates?: boolean;
  updateCheckStatus?: string | null;
  onCheckUpdates?: () => void;
  onApplyUpdate?: () => void;
}

const DENOISER_OPTIONS: { value: DenoiserEngine; label: string; hint: string }[] = [
  { value: 'rnnoise', label: 'RNNoise (рекомендуемый, 48 кГц)', hint: 'Честные 48 кГц: сохраняет чистоту и верха голоса, ~0.5% CPU' },
  { value: 'gtcrn', label: 'GTCRN (16 кГц, жёсткий)', hint: 'Сильнее давит клавиатуру и шум, но режет частоты выше 8 кГц (голос глуше)' },
  { value: 'webrtc', label: 'Встроенный WebRTC', hint: 'Базовый шумодав браузера' },
  { value: 'off', label: 'Выключен', hint: 'Чистый сигнал 48 кГц (для тихой комнаты или NVIDIA Broadcast)' },
];

function formatElectronAccelerator(e: KeyboardEvent): string | null {
  const code = e.code;
  if (
    code === 'ControlLeft' ||
    code === 'ControlRight' ||
    code === 'ShiftLeft' ||
    code === 'ShiftRight' ||
    code === 'AltLeft' ||
    code === 'AltRight' ||
    code === 'MetaLeft' ||
    code === 'MetaRight'
  ) {
    return null;
  }

  let keyPart: string | null = null;
  if (/^Key([A-Z])$/.test(code)) keyPart = code.slice(3);
  else if (/^Digit([0-9])$/.test(code)) keyPart = code.slice(5);
  else if (/^Numpad([0-9])$/.test(code)) keyPart = `num${code.slice(6)}`;
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) keyPart = code;
  else {
    const special: Record<string, string> = {
      Insert: 'Insert',
      Delete: 'Delete',
      Home: 'Home',
      End: 'End',
      PageUp: 'PageUp',
      PageDown: 'PageDown',
      Backspace: 'Backspace',
      Space: 'Space',
      Tab: 'Tab',
      Backquote: '`',
      Minus: '-',
      Equal: '=',
      BracketLeft: '[',
      BracketRight: ']',
      Semicolon: ';',
      Quote: "'",
      Comma: ',',
      Period: '.',
      Slash: '/',
      Backslash: '\\',
      ArrowUp: 'Up',
      ArrowDown: 'Down',
      ArrowLeft: 'Left',
      ArrowRight: 'Right',
      NumpadAdd: 'numadd',
      NumpadSubtract: 'numsub',
      NumpadMultiply: 'nummult',
      NumpadDivide: 'numdiv',
      NumpadDecimal: 'numdec',
    };
    keyPart = special[code] || null;
  }

  if (!keyPart) return null;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push('CommandOrControl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  parts.push(keyPart);
  return parts.join('+');
}

function prettyHotkey(acc: string): string {
  if (!acc) return 'Не назначено';
  return acc
    .replace('CommandOrControl', 'Ctrl')
    .replace('MouseMiddle', 'Мышь 3 (Колёсико)')
    .replace('Mouse4', 'Мышь 4 (Боковая)')
    .replace('Mouse5', 'Мышь 5 (Боковая)');
}

function denoiserBadgeLabel(active: ActiveDenoiserStatus): string {
  switch (active) {
    case 'gtcrn':
      return 'GTCRN 48 кГц активен';
    case 'rnnoise':
      return 'RNNoise 48 кГц активен';
    case 'webrtc':
      return 'WebRTC шумодав';
    default:
      return 'Без шумодава';
  }
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  networkFirst,
  session,
  lobbyConnected,
  voiceSession,
  backupCount,
  micLevel,
  activeDenoiser,
  micTestEnabled,
  micTestError,
  netStats,
  onToggleMicTest,
  onChange,
  onClose,
  availableUpdate,
  updatingApp = false,
  checkingUpdates = false,
  updateCheckStatus,
  onCheckUpdates,
  onApplyUpdate,
}) => {
  const [report, setReport] = useState('');
  const [tab, setTab] = useState<'audio' | 'hotkeys' | 'network' | 'app' | 'profile' | 'appearance' | 'notifications'>(networkFirst ? 'network' : 'audio');
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([]);
  const [recordingField, setRecordingField] = useState<'mute' | 'deafen' | 'ptt' | null>(null);

  // Capture keyboard accelerator for Mute / Deafen
  useEffect(() => {
    if (recordingField !== 'mute' && recordingField !== 'deafen') return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Escape') {
        setRecordingField(null);
        return;
      }
      const acc = formatElectronAccelerator(e);
      if (!acc) return;
      if (recordingField === 'mute') onChange({ muteHotkey: acc });
      else onChange({ deafenHotkey: acc });
      setRecordingField(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recordingField, onChange]);

  const startPttCapture = async () => {
    setRecordingField('ptt');
    if (window.vcAPI?.capturePttOnce) {
      const captured = await window.vcAPI.capturePttOnce();
      if (captured) {
        onChange({ pttKey: captured });
      }
      setRecordingField(null);
      return;
    }
    // Browser fallback
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      if (e.code !== 'Escape') {
        onChange({ pttKey: e.code.replace(/^Key/, '') });
      }
      window.removeEventListener('keydown', onKey, true);
      setRecordingField(null);
    };
    window.addEventListener('keydown', onKey, true);
  };

  useEffect(() => {
    const loadDevices = async () => {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        setInputs(devices.filter((d) => d.kind === 'audioinput'));
        setOutputs(devices.filter((d) => d.kind === 'audiooutput'));
      } catch {
        // ignore
      }
    };
    void loadDevices();
    navigator.mediaDevices?.addEventListener('devicechange', loadDevices);
    return () => {
      navigator.mediaDevices?.removeEventListener('devicechange', loadDevices);
      onToggleMicTest(false);
    };
  }, [onToggleMicTest]);

  useEffect(() => {
    if (tab !== 'audio' && micTestEnabled) onToggleMicTest(false);
  }, [tab, micTestEnabled, onToggleMicTest]);

  const selectedDenoiserMeta = DENOISER_OPTIONS.find((o) => o.value === settings.denoiser);

  return (
    <Dialog onClose={onClose} capturingKey={!!recordingField}>
      <div className="modal modal-wide preferences" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2 id="dialog-title">Настройки <span className="nav-crumb">/</span> {{
            audio: 'Звук', hotkeys: 'Клавиши', network: 'Связь', app: 'Приложение',
            profile: 'Профиль', appearance: 'Внешний вид', notifications: 'Уведомления',
          }[tab]}</h2>
          <SettingsSearch select={setTab}/>
          <button className="icon-btn" onClick={onClose} title="Закрыть">
            <X size={18} />
          </button>
        </div>

        <div className="settings-layout">
          <aside className="settings-nav">
            <button className={tab === 'audio' ? 'active' : ''} onClick={() => setTab('audio')}>
              <Mic size={16} /> Звук
            </button>
            <button className={tab === 'hotkeys' ? 'active' : ''} onClick={() => setTab('hotkeys')}>
              <Keyboard size={16} /> Клавиши
            </button>
            <button className={tab === 'network' ? 'active' : ''} onClick={() => setTab('network')}>
              <Wifi size={16} /> Связь
            </button>
            <button className={tab === 'app' ? 'active' : ''} onClick={() => setTab('app')}>
              <SlidersHorizontal size={16} /> Приложение
            </button>
            <button className={tab === 'profile' ? 'active' : ''} onClick={() => setTab('profile')}>
              <UserRound size={16} /> Профиль
            </button>
            <button className={tab === 'appearance' ? 'active' : ''} onClick={() => setTab('appearance')}>
              <Palette size={16} /> Внешний вид
            </button>
            <button className={tab === 'notifications' ? 'active' : ''} onClick={() => setTab('notifications')}>
              <Bell size={16} /> Уведомления
            </button>
          </aside>

          <div className="settings-content" key={tab}>
            {tab === 'audio' && (
              <div className="settings-stack">
                <div className="two-col">
                  <label className="field">
                    <span>Микрофон</span>
                    <select
                      value={settings.inputDeviceId}
                      onChange={(e) => onChange({ inputDeviceId: e.target.value })}
                    >
                      <option value="default">Системный по умолчанию</option>
                      {inputs
                        .filter((d) => d.deviceId && d.deviceId !== 'default')
                        .map((d) => (
                          <option key={d.deviceId} value={d.deviceId}>
                            {d.label || `Микрофон (${d.deviceId.slice(0, 6)})`}
                          </option>
                        ))}
                    </select>
                  </label>

                  <label className="field">
                    <span>Наушники / колонки</span>
                    <select
                      value={settings.outputDeviceId}
                      onChange={(e) => onChange({ outputDeviceId: e.target.value })}
                    >
                      <option value="default">Системное по умолчанию</option>
                      {outputs
                        .filter((d) => d.deviceId && d.deviceId !== 'default')
                        .map((d) => (
                          <option key={d.deviceId} value={d.deviceId}>
                            {d.label || `Динамики (${d.deviceId.slice(0, 6)})`}
                          </option>
                        ))}
                    </select>
                  </label>
                </div>

                <MicrophoneProfiles settings={settings} onChange={onChange}/>
                {/* Live Mic Test + Noise Gate Meter */}
                <div className="dsp-box">
                  <div className="field-row">
                    <span className="dsp-title">
                      <Sparkles size={14} color="#818cf8" /> Проверка звука
                    </span>
                    <button
                      type="button"
                      className={`btn-xs ${micTestEnabled ? 'btn-danger' : 'btn-primary'}`}
                      onClick={() => onToggleMicTest(!micTestEnabled)}
                    >
                      <Volume2 size={13} /> {micTestEnabled ? 'Остановить тест' : 'Проверить микрофон'}
                    </button>
                  </div>

                  <div className="vad-meter">
                    <div
                      className={`vad-fill ${micLevel >= settings.vadThreshold ? 'active' : ''}`}
                      style={{ width: `${Math.min(100, micLevel)}%` }}
                    />
                    {settings.inputMode === 'vad' && (
                      <div className="vad-threshold-line" style={{ left: `${settings.vadThreshold}%` }} />
                    )}
                  </div>

                  {micTestEnabled && <small role="status">Во время проверки микрофон слышите только вы.</small>}
                  {micTestError && <div className="error-box">{micTestError}</div>}

                  <div className="two-col">
                    <label className="field">
                      <div className="field-row">
                        <span>Громкость микрофона</span>
                        <span className="vol-label">{settings.inputGainPct}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={400}
                        step={5}
                        value={settings.inputGainPct}
                        onChange={(e) => onChange({ inputGainPct: Number(e.target.value) })}
                      />
                    </label>

                    <label className="field">
                      <div className="field-row">
                        <span>{settings.devMode ? 'Порог Noise Gate (VAD)' : 'Порог включения'}</span>
                        <span className="vol-label">{settings.vadThreshold}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={75}
                        value={settings.vadThreshold}
                        disabled={settings.inputMode !== 'vad'}
                        onChange={(e) => onChange({ vadThreshold: Number(e.target.value) })}
                      />
                    </label>
                  </div>
                </div>

                {!settings.devMode ? (
                  <label className="checkbox-row">
                    <input type="checkbox" checked={settings.denoiser !== 'off'}
                      onChange={e => onChange(e.target.checked
                        ? { denoiser: settings.preferredDenoiser ?? 'rnnoise' }
                        : { denoiser: 'off', preferredDenoiser: settings.denoiser === 'off' ? settings.preferredDenoiser : settings.denoiser })} />
                    <span>Убирать фоновый шум</span>
                  </label>
                ) : (
                <label className="field">
                  <div className="field-row">
                    <span>Шумоподавление</span>
                    <span className="dsp-badge">{denoiserBadgeLabel(activeDenoiser)}</span>
                  </div>
                  <select
                    value={settings.denoiser}
                    onChange={(e) => onChange({ denoiser: e.target.value as DenoiserEngine })}
                  >
                    {DENOISER_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  {selectedDenoiserMeta && <span className="help-text">{selectedDenoiserMeta.hint}</span>}
                </label>
                )}

                <div className="field">
                  <span>Когда включать микрофон</span>
                  <div className="segmented">
                    <button
                      type="button"
                      className={settings.inputMode === 'vad' ? 'active' : ''}
                      onClick={() => onChange({ inputMode: 'vad' })}
                    >
                      Когда говорю
                    </button>
                    <button
                      type="button"
                      className={settings.inputMode === 'ptt' ? 'active' : ''}
                      onClick={() => onChange({ inputMode: 'ptt' })}
                    >
                      Пока держу кнопку
                    </button>
                  </div>
                </div>

                <div className="dsp-toggles">
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={settings.echoCancellation}
                      onChange={(e) => onChange({ echoCancellation: e.target.checked })}
                    />
                    <span>Подавление эха (включите, если вы без наушников)</span>
                  </label>

                  {settings.devMode && <>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={settings.highPassEnabled}
                      onChange={(e) => onChange({ highPassEnabled: e.target.checked })}
                    />
                    <span>Фильтр низкого гула (High-Pass 75 Гц: стол, кулеры, «П/Б»)</span>
                  </label>

                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={settings.compressorEnabled}
                      onChange={(e) => onChange({ compressorEnabled: e.target.checked })}
                    />
                    <span>Мягкий компрессор и лимитер (выравнивает громкость речи)</span>
                  </label>

                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={settings.clarityEqEnabled}
                      onChange={(e) => onChange({ clarityEqEnabled: e.target.checked })}
                    />
                    <span>Чёткость голоса (лёгкий EQ +2.2 дБ на 3.8 кГц для глухих гарнитур)</span>
                  </label>

                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={settings.autoGainControl}
                      onChange={(e) => onChange({ autoGainControl: e.target.checked })}
                    />
                    <span>Авторегулировка усиления браузера (AGC)</span>
                  </label>
                  </>}

                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={settings.soundEffects}
                      onChange={(e) => onChange({ soundEffects: e.target.checked })}
                    />
                    <Headphones size={15} />
                    <span>Звуки входа, выхода и выключения микрофона</span>
                  </label>
                </div>
              </div>
            )}

            {tab === 'hotkeys' && (
              <div className="settings-stack">
                <p className="help-text">
                  Клавиши работают и в играх. Нажмите на сочетание, чтобы изменить его. Для отмены нажмите Esc.
                </p>

                <div className="field">
                  <span>Включить / выключить микрофон</span>
                  <div className="hotkey-row">
                    <button
                      type="button"
                      className={`hotkey-btn ${recordingField === 'mute' ? 'recording' : ''}`}
                      onClick={() => setRecordingField(recordingField === 'mute' ? null : 'mute')}
                    >
                      {recordingField === 'mute'
                        ? 'Нажмите клавишу или комбинацию... (Esc - отмена)'
                        : prettyHotkey(settings.muteHotkey)}
                    </button>
                    {settings.muteHotkey && (
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => onChange({ muteHotkey: '' })}
                        title="Отключить клавишу"
                      >
                        <X size={15} />
                      </button>
                    )}
                  </div>
                </div>

                <div className="field">
                  <span>Отключить звук и микрофон</span>
                  <div className="hotkey-row">
                    <button
                      type="button"
                      className={`hotkey-btn ${recordingField === 'deafen' ? 'recording' : ''}`}
                      onClick={() => setRecordingField(recordingField === 'deafen' ? null : 'deafen')}
                    >
                      {recordingField === 'deafen'
                        ? 'Нажмите клавишу или комбинацию... (Esc - отмена)'
                        : prettyHotkey(settings.deafenHotkey)}
                    </button>
                    {settings.deafenHotkey && (
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => onChange({ deafenHotkey: '' })}
                        title="Отключить клавишу"
                      >
                        <X size={15} />
                      </button>
                    )}
                  </div>
                </div>

                <div className="field">
                  <span>Удерживать, чтобы говорить</span>
                  <div className="hotkey-row">
                    <button
                      type="button"
                      className={`hotkey-btn ${recordingField === 'ptt' ? 'recording' : ''}`}
                      onClick={() => void startPttCapture()}
                    >
                      {recordingField === 'ptt'
                        ? 'Нажмите клавишу или кнопку мыши 3/4/5... (Esc - отмена)'
                        : prettyHotkey(settings.pttKey)}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {tab === 'network' && (
              <div className="settings-stack network-settings">
                <div className="field">
                  <span>Способ связи</span>
                  <div className="segmented">
                    <button
                      type="button"
                      className={settings.transportMode === 'auto' ? 'active' : ''}
                      onClick={() => onChange({ transportMode: 'auto' })}
                    >
                      {settings.devMode ? 'Автоматически' : 'Обычный'}
                    </button>
                    <button
                      type="button"
                      className={settings.transportMode === 'tcp' ? 'active' : ''}
                      onClick={() => onChange({ transportMode: 'tcp' })}
                    >
                      {settings.devMode ? 'Только TCP' : 'Резервный'}
                    </button>
                  </div>
                  <p className="help-text">
                    {settings.devMode
                      ? 'При потерях звука Spoke попробует TCP. Смена режима остановит показ экрана.'
                      : 'Если звук прерывается, выберите «Резервный». Смена режима остановит показ экрана.'}
                  </p>
                </div>

                <div className="voice-only-setting">
                  <label className="checkbox-row">
                    <input type="checkbox" checked={settings.voiceOnly} onChange={e => onChange({ voiceOnly: e.target.checked })} />
                    <span>Только голос</span>
                  </label>
                  <p className="help-text">{settings.devMode ? 'Opus до 24 кбит/с.' : 'Экономит трафик.'} Показ и просмотр экрана отключатся.</p>
                </div>
                {!settings.devMode ? (
                  <div className="connection-details">
                    <div>Список комнат <strong>{lobbyConnected ? 'Доступен' : 'Нет связи'}</strong></div>
                    <div>Голос <strong>{netStats.connectionState === 'connected'
                      ? (netStats.audioLossPct ?? 0) >= 5 || (netStats.rttMs ?? 0) >= 250 ? 'Есть перебои' : 'Подключён'
                      : netStats.connectionState === 'disconnected' ? 'Вне комнаты' : 'Подключение…'}</strong></div>
                    <p className="help-text">Резерв выбирается звёздочкой при входе. При переходе на другой сервер микрофон выключится.</p>
                  </div>
                ) : <>
                <div className="diag-grid">
                  <div className="diag-card"><span>Голос</span><strong>
                    {netStats.connectionState === 'connected' ? netStats.protocol :
                      netStats.connectionState === 'disconnected' ? 'Вне комнаты' : 'Подключение'}</strong></div>
                  <div className="diag-card"><span>Задержка</span><strong>
                    {netStats.rttMs !== null ? netStats.rttMs + ' мс' : '—'}</strong></div>
                  <div className="diag-card"><span>Потери звука</span><strong>
                    {netStats.audioLossPct != null ? netStats.audioLossPct + '%' : '—'}</strong></div>
                  <div className="diag-card"><span>Джиттер звука</span><strong>
                    {netStats.jitterMs != null ? netStats.jitterMs + ' мс' : '—'}</strong></div>
                  <div className="diag-card"><span>Общие потери</span><strong>
                    {netStats.packetLossPct !== null ? netStats.packetLossPct + '%' : '—'}</strong></div>
                  <div className="diag-card"><span>Видео</span><strong>
                    {netStats.videoBitrateKbps !== null ? (netStats.videoBitrateKbps / 1000).toFixed(1) + ' Мбит/с' : '—'}</strong></div>
                </div>
                <div className="connection-details">
                  <div>Список комнат <strong>{lobbyConnected ? 'Доступен' : voiceSession ? 'Нет связи' : 'Не подключён'}</strong></div>
                  <div>Соединение <strong>{voiceSession ? (voiceSession.protocolVersion >= 2 ? 'HTTPS / WSS' : 'HTTP · старый сервер') : 'Нет активного сервера'}</strong></div>
                  <div>TURN/TLS <strong>{voiceSession ? (voiceSession.turn ? 'Настроен на сервере' : 'Не настроен') : '—'}</strong></div>
                  <div>Резервных серверов <strong>{backupCount}</strong></div>
                  <p className="help-text">Резерв выбирается звёздочкой при входе. Микрофон на резерве выключен.</p>
                </div>
                </>}
                <div>
                  <button type="button" className="btn-ghost btn-xs network-export" onClick={async ()=>{
                    try {setReport(await window.vcAPI!.diagnostics(netStats,lobbyConnected) ? 'Отчёт сохранён.' : '');}
                    catch {setReport('Не удалось сохранить отчёт. Выберите другую папку.');}
                  }}><Download size={15}/>Сохранить отчёт о связи</button>
                  <p className="help-text" role="status">{report || 'Версия приложения, Windows и качество связи. Без имён, адресов, приглашений и сообщений.'}</p>
                </div>
              </div>
            )}

            {tab === 'app' && (
              <div className="settings-stack">
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={settings.minimizeToTray}
                    onChange={(e) => onChange({ minimizeToTray: e.target.checked })}
                  />
                  <span>При закрытии окна оставлять Spoke рядом с часами</span>
                </label>

                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={settings.autoConnect}
                    onChange={(e) => onChange({ autoConnect: e.target.checked })}
                  />
                  <span>Автоматически подключаться к последнему серверу при запуске</span>
                </label>

                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={settings.launchAtStartup}
                    onChange={(e) => onChange({ launchAtStartup: e.target.checked })}
                  />
                  <span>Запускать Spoke вместе с Windows</span>
                </label>

                <div>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={settings.checkGithubUpdates}
                      onChange={(e) => onChange({ checkGithubUpdates: e.target.checked })}
                    />
                    <span>Проверять обновления на GitHub</span>
                  </label>
                  <p data-updates className="help-text">
                    Подписанные патчи загружаются с официального репозитория Spoke. Обновления от подключённого сервера работают независимо.
                  </p>
                  <div className="update-check-row">
                    {onCheckUpdates && (
                      <button
                        type="button"
                        className="btn-ghost btn-xs"
                        disabled={checkingUpdates || updatingApp}
                        onClick={onCheckUpdates}
                      >
                        {checkingUpdates ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
                        <span>{checkingUpdates ? 'Проверяю…' : 'Проверить обновления'}</span>
                      </button>
                    )}
                    {availableUpdate && onApplyUpdate && (
                      <button
                        type="button"
                        className="btn-primary btn-xs"
                        disabled={updatingApp}
                        onClick={onApplyUpdate}
                      >
                        {updatingApp ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
                        <span>{updatingApp ? 'Обновление…' : `Обновить до ${availableUpdate.version}`}</span>
                      </button>
                    )}
                    {availableUpdate && <span className="help-text">При перезапуске встроенные серверы остановятся.</span>}
                    {updateCheckStatus && <span className="update-check-status">{updateCheckStatus}</span>}
                  </div>
                </div>

                <p className="help-text">
                  Щёлкните правой кнопкой по значку Spoke рядом с часами, чтобы выключить звук или выйти.
                </p>
                <div>
                  <label className="checkbox-row">
                    <input id="dev-mode" type="checkbox" checked={settings.devMode}
                      onChange={e => onChange({ devMode: e.target.checked })} />
                    <span>DEV Mode</span>
                  </label>
                  <p className="help-text">Показывать дополнительные настройки звука, видео и сети. При отключении ваши настройки сохранятся.</p>
                </div>
              </div>
            )}
            {tab === 'profile' && <ProfileSettings settings={settings} session={session} onChange={onChange}/>}
            {tab === 'appearance' && <AppearanceSettings settings={settings} onChange={onChange}/>}
            {tab === 'notifications' && <NotificationSettings settings={settings} onChange={onChange}/>}
          </div>
        </div>
      </div>
    </Dialog>
  );
};
