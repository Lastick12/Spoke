import { Dialog } from './Dialog';
import React, { useEffect, useState } from 'react';
import { Monitor, AppWindow, Volume2, VolumeX, RefreshCw, X, Play, Film, Gamepad2 } from 'lucide-react';
import type {
  DesktopSourceItem,
  ShareResolution,
  ShareScenario,
  UserSettings,
  VideoCodecChoice,
} from '../types';

interface ScreenShareModalProps {
  preset: UserSettings['sharePreset'];
  devMode: boolean;
  isSwitching?: boolean;
  onClose: () => void;
  onStart: (sourceId: string, sourceName: string, preset: UserSettings['sharePreset']) => void;
}

const RESOLUTIONS: { value: ShareResolution; label: string }[] = [
  { value: '720p', label: '720p' },
  { value: '1080p', label: '1080p' },
  { value: '1440p', label: '1440p' },
  { value: 'native', label: 'Нативное' },
];

const BITRATES = [2, 4, 6, 8, 12, 15] as const;

const CODECS: { value: VideoCodecChoice; label: string }[] = [
  { value: 'h264', label: 'H.264 (GPU)' },
  { value: 'av1', label: 'AV1' },
  { value: 'vp8', label: 'VP8' },
  { value: 'vp9', label: 'VP9' },
];

export const ScreenShareModal: React.FC<ScreenShareModalProps> = ({
  preset,
  devMode,
  isSwitching = false,
  onClose,
  onStart,
}) => {
  const [sources, setSources] = useState<DesktopSourceItem[]>([]);
  const [tab, setTab] = useState<'screen' | 'window'>('window');
  const [selectedId, setSelectedId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [localPreset, setLocalPreset] = useState<UserSettings['sharePreset']>({ ...preset });

  const changeTab = (next: 'window' | 'screen') => {
    if (next === tab) return;
    setSelectedId('');
    setTab(next);
  };

  const loadSources = async () => {
    setLoading(true);
    setSelectedId('');
    try {
      if (window.vcAPI) {
        const list = await window.vcAPI.getDesktopSources();
        setSources(list);
        const firstWin = list.find((s) => s.kind === 'window');
        const firstScr = list.find((s) => s.kind === 'screen');
        if (!firstWin && firstScr) setTab('screen');
        if (!firstScr && firstWin) setTab('window');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSources();
  }, []);

  const filtered = sources.filter((s) => s.kind === tab);
  const selectedSource = loading ? undefined : filtered.find((s) => s.id === selectedId);
  const isWindowSelected = tab === 'window';

  const applyScenario = (scenario: ShareScenario) => {
    setLocalPreset((p) => ({
      ...p,
      scenario,
      fps: scenario === 'cinema' ? 30 : 60,
    }));
  };

  return (
    <Dialog onClose={onClose}>
      <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2 id="dialog-title">{isSwitching ? 'Изменить показ экрана' : 'Показать экран'}</h2>
          <button className="icon-btn" onClick={onClose} title="Закрыть">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <div className="share-tabs-row">
            <div className="segmented">
              <button type="button" className={tab === 'window' ? 'active' : ''} onClick={() => changeTab('window')}>
                <AppWindow size={15} /> Окна игр и программ ({sources.filter((s) => s.kind === 'window').length})
              </button>
              <button type="button" className={tab === 'screen' ? 'active' : ''} onClick={() => changeTab('screen')}>
                <Monitor size={15} /> Экраны ({sources.filter((s) => s.kind === 'screen').length})
              </button>
            </div>
            <button type="button" className="btn-ghost" disabled={loading} onClick={loadSources}>
              <RefreshCw size={14} /> Обновить
            </button>
          </div>

          <div key={tab} className="sources-grid">
            {loading && <div className="empty-hint">Загрузка списка экранов и окон...</div>}
            {!loading && filtered.length === 0 && <div className="empty-hint">Нет доступных источников</div>}
            {!loading &&
              filtered.map((src) => (
                <button
                  key={src.id}
                  type="button"
                  aria-pressed={selectedId === src.id}
                  className={`source-card ${selectedId === src.id ? 'selected' : ''}`}
                  onClick={() => setSelectedId(src.id)}
                >
                  <div className="source-thumb">
                    <img src={src.thumbnail} alt={src.name} />
                  </div>
                  <div className="source-meta">
                    {src.appIcon && <img src={src.appIcon} alt="" className="source-icon" />}
                    <span title={src.name}>{src.name}</span>
                  </div>
                </button>
              ))}
          </div>

          <div className="share-options">
            <div className="opt-group">
              <span>Что показываете?</span>
              <div className="segmented">
                <button
                  type="button"
                  className={localPreset.scenario === 'game' ? 'active' : ''}
                  onClick={() => applyScenario('game')}
                >
                  <Gamepad2 size={14} /> Игра (плавность)
                </button>
                <button
                  type="button"
                  className={localPreset.scenario === 'cinema' ? 'active' : ''}
                  onClick={() => applyScenario('cinema')}
                >
                  <Film size={14} /> Кино / Текст (чёткость)
                </button>
              </div>
            </div>

            {devMode ? <>
            <div className="opt-group">
              <span>Частота кадров</span>
              <div className="segmented">
                {([30, 60] as const).map((fps) => (
                  <button
                    key={fps}
                    type="button"
                    className={localPreset.fps === fps ? 'active' : ''}
                    onClick={() => setLocalPreset((p) => ({ ...p, fps }))}
                  >
                    {fps} FPS
                  </button>
                ))}
              </div>
            </div>

            <div className="opt-group">
              <span>Разрешение</span>
              <div className="segmented">
                {RESOLUTIONS.map((res) => (
                  <button
                    key={res.value}
                    type="button"
                    className={localPreset.resolution === res.value ? 'active' : ''}
                    onClick={() => setLocalPreset((p) => ({ ...p, resolution: res.value }))}
                  >
                    {res.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="opt-group">
              <span>Кодек</span>
              <div className="segmented">
                {CODECS.map((codec) => (
                  <button
                    key={codec.value}
                    type="button"
                    className={localPreset.codec === codec.value ? 'active' : ''}
                    onClick={() => setLocalPreset((p) => ({ ...p, codec: codec.value }))}
                  >
                    {codec.label}
                  </button>
                ))}
              </div>
            </div>
            </> : (
              <div className="opt-group">
                <span>Качество изображения</span>
                <div className="segmented">
                  {RESOLUTIONS.map(({value}, i) => (
                    <button key={value} type="button" className={localPreset.resolution === value ? 'active' : ''}
                      onClick={() => setLocalPreset(p => ({ ...p, resolution: value, bitrateMbps: ([2, 6, 12, 15] as const)[i] }))}>
                      {['Экономное', 'Обычное', 'Высокое', 'Исходное'][i]}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {devMode && (
          <div className="opt-group">
            <span>Потолок битрейта (Мбит/с)</span>
            <div className="segmented">
              {BITRATES.map((mbps) => (
                <button
                  key={mbps}
                  type="button"
                  className={localPreset.bitrateMbps === mbps ? 'active' : ''}
                  onClick={() => setLocalPreset((p) => ({ ...p, bitrateMbps: mbps }))}
                >
                  {mbps} Мбит
                </button>
              ))}
            </div>
          </div>
          )}

          <div className="share-audio-box">
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={localPreset.withAudio}
                onChange={(e) => setLocalPreset((p) => ({ ...p, withAudio: e.target.checked }))}
              />
              {localPreset.withAudio ? <Volume2 size={16} /> : <VolumeX size={16} />}
              <span>
                Передавать звук{devMode && (localPreset.scenario === 'cinema' ? ' (стерео 192 кбит/с)' : ' (стерео 128 кбит/с)')}
              </span>
            </label>

            {localPreset.withAudio && (!isWindowSelected || !localPreset.isolateWindowAudio) && (
              <p className="host-warning">Участники услышат звук всех программ, кроме Spoke.</p>
            )}
            {localPreset.withAudio && isWindowSelected && (
              <div className="segmented" style={{ marginTop: 6 }}>
                <button
                  type="button"
                  className={localPreset.isolateWindowAudio ? 'active' : ''}
                  onClick={() => setLocalPreset((p) => ({ ...p, isolateWindowAudio: true }))}
                >
                  Только это приложение
                </button>
                <button
                  type="button"
                  className={!localPreset.isolateWindowAudio ? 'active' : ''}
                  onClick={() => setLocalPreset((p) => ({ ...p, isolateWindowAudio: false }))}
                >
                  Весь компьютер, кроме Spoke
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="modal-footer">
          <span className="share-selection" role="status" title={selectedSource?.name}>
            {selectedSource?.name || (isWindowSelected ? 'Выберите окно' : 'Выберите экран')}
          </span>
          <button type="button" className="btn-ghost" onClick={onClose}>
            Отмена
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={!selectedSource}
            onClick={() => selectedSource && onStart(selectedSource.id, selectedSource.name, localPreset)}
          >
            <Play size={16} /> {isSwitching ? 'Применить' : 'Начать показ'}
          </button>
        </div>
      </div>
    </Dialog>
  );
};
