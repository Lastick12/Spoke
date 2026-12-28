import React, { useEffect, useRef, useState } from 'react';
import {
  Maximize2, ZoomIn, ZoomOut,
  Minimize2,
  Volume2,
  VolumeX,
  X,
  Expand,
  Shrink,
  ExternalLink,
  Info,
  CornerDownLeft,
} from 'lucide-react';
import { useVideoZoom } from './useVideoZoom';
import type { Track } from 'livekit-client';
import type { StreamQualityMode } from '../types';
import { collectVideoTrackTelemetry, type StreamVideoTelemetry } from '../network/transportPatch';

const QUALITY_ORDER: StreamQualityMode[] = ['auto', 'high', 'medium', 'low'];
const QUALITY_LABEL: Record<StreamQualityMode, string> = {
  auto: 'Авто',
  high: 'Макс',
  medium: '720p',
  low: '480p',
};
const QUALITY_FULL: Record<StreamQualityMode, string> = {
  auto: 'Авто (адаптивное)',
  high: 'Высокое',
  medium: 'Среднее (720p)',
  low: 'Низкое (480p)',
};

interface StreamViewerProps {
  streamerName: string;
  streamTitle?: string | null;
  videoTrack: Track | null;
  isLocal: boolean;
  devMode: boolean;
  compact: boolean;
  bitrateKbps?: number | null;
  volumePct: number;
  qualityMode?: StreamQualityMode;
  onQualityChange?: (mode: StreamQualityMode) => void;
  onVolumeChange: (pct: number | 'toggle') => void;
  onClose: () => void;
}

export const StreamViewer: React.FC<StreamViewerProps> = ({
  streamerName,
  streamTitle,
  videoTrack,
  isLocal,
  compact,
  devMode,
  bitrateKbps,
  volumePct,
  qualityMode = 'auto',
  onQualityChange,
  onVolumeChange,
  onClose,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const popoutWinRef = useRef<Window | null>(null);
  const popoutVideoRef = useRef<HTMLVideoElement | null>(null);
  const hideTimerRef = useRef<number | null>(null);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [toolbarHidden, setToolbarHidden] = useState(false);
  const zoom = useVideoZoom(videoTrack);
  const [fsError, setFsError] = useState(false);
  const [fillMode, setFillMode] = useState(false);
  const [poppedOut, setPoppedOut] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [resolutionLabel, setResolutionLabel] = useState('');
  const [fpsLabel, setFpsLabel] = useState<number | null>(null);
  const [telemetry, setTelemetry] = useState<StreamVideoTelemetry | null>(null);

  // Attach track to main video element when not popped out
  useEffect(() => {
    if (poppedOut) return;
    const el = videoRef.current;
    if (!el || !videoTrack) return;
    videoTrack.attach(el);

    const onResize = () => {
      if (el.videoWidth && el.videoHeight) {
        setResolutionLabel(`${el.videoWidth}×${el.videoHeight}`);
      }
    };
    el.addEventListener('loadedmetadata', onResize);
    el.addEventListener('resize', onResize);

    let lastFrames = 0;
    let lastTs = performance.now();
    const fpsTimer = window.setInterval(() => {
      if (typeof el.getVideoPlaybackQuality === 'function') {
        const q = el.getVideoPlaybackQuality();
        const now = performance.now();
        const dt = (now - lastTs) / 1000;
        if (dt > 0.3 && q.totalVideoFrames >= lastFrames) {
          setFpsLabel(Math.round((q.totalVideoFrames - lastFrames) / dt));
        }
        lastFrames = q.totalVideoFrames;
        lastTs = now;
      }
    }, 1000);

    return () => {
      clearInterval(fpsTimer);
      el.removeEventListener('loadedmetadata', onResize);
      el.removeEventListener('resize', onResize);
      videoTrack.detach(el);
    };
  }, [videoTrack, poppedOut]);

  // Keep Pop-out window video element updated if track replaces live while popped out
  useEffect(() => {
    if (!poppedOut || !popoutVideoRef.current || !videoTrack) return;
    const popEl = popoutVideoRef.current;
    videoTrack.attach(popEl);
    return () => {
      videoTrack.detach(popEl);
    };
  }, [videoTrack, poppedOut]);

  // Close pop-out cleanly if component unmounts
  useEffect(() => {
    return () => {
      if (popoutWinRef.current && !popoutWinRef.current.closed) {
        popoutWinRef.current.close();
      }
      popoutWinRef.current = null;
      popoutVideoRef.current = null;
    };
  }, []);

  // Poll detailed codec/bitrate/jitter telemetry when stats HUD is toggled on
  useEffect(() => {
    if (!devMode || !showStats) return;
    const poll = async () => {
      const info = await collectVideoTrackTelemetry(videoTrack?.mediaStreamTrack?.id, isLocal);
      setTelemetry(info);
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1000);
    return () => clearInterval(timer);
  }, [devMode, showStats, videoTrack, isLocal]);

  // Fullscreen change listener + auto-hide toolbar after 2s idle
  useEffect(() => {
    const onFsChange = () => {
      const fs = Boolean(document.fullscreenElement && document.fullscreenElement === containerRef.current);
      setIsFullscreen(fs);
      setToolbarHidden(false);
      if (hideTimerRef.current !== null) {
        clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
      if (fs) {
        hideTimerRef.current = window.setTimeout(() => setToolbarHidden(true), 2000);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && document.fullscreenElement === containerRef.current && document.fullscreenElement)
        void document.exitFullscreen().catch(() => setFsError(true));
    };
    document.addEventListener('keydown', escape);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('keydown', escape);
      if (hideTimerRef.current !== null) clearTimeout(hideTimerRef.current);
    };
  }, []);

  const handleMouseMoveInStage = () => {
    if (!isFullscreen) return;
    setToolbarHidden(false);
    if (hideTimerRef.current !== null) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => setToolbarHidden(true), 2000);
  };

  const toggleFullscreen = async () => {
    if (!containerRef.current) return;
    setFsError(false);
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await containerRef.current.requestFullscreen();
    } catch { setFsError(true); }
  };

  const openPopout = () => {
    if (!videoTrack) return;
    if (popoutWinRef.current && !popoutWinRef.current.closed) {
      popoutWinRef.current.focus();
      return;
    }
    const win = window.open('', `vc-popout-${Date.now()}`, 'width=1120,height=650');
    if (!win) return;

    if (document.fullscreenElement === containerRef.current && document.fullscreenElement) void document.exitFullscreen();
    const titleText = streamTitle ? `${streamerName} - ${streamTitle}` : `Показ экрана · ${streamerName}`;
    win.document.title = `Spoke - ${titleText}`;
    win.document.head.innerHTML = `<style>
      html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #000; overflow: hidden; font-family: 'Segoe UI', sans-serif; }
      video { width: 100%; height: 100%; object-fit: contain; display: block; }
      .hint { position: fixed; bottom: 12px; right: 14px; background: rgba(13,16,22,0.75); color: #cbd5e1; font-size: 12px; padding: 5px 10px; border-radius: 6px; opacity: 0; transition: opacity 0.2s; pointer-events: none; }
      body:hover .hint { opacity: 1; }
    </style>`;
    win.document.body.innerHTML = '';

    const vid = win.document.createElement('video');
    vid.autoplay = true;
    vid.playsInline = true;
    vid.muted = true;
    vid.addEventListener('dblclick', () => {
      if (win.document.fullscreenElement) {
        void win.document.exitFullscreen();
      } else {
        void win.document.documentElement.requestFullscreen().catch(() => { hint.textContent = 'Не удалось открыть полный экран'; });
      }
    });
    const hint = win.document.createElement('div');
    hint.className = 'hint';
    hint.textContent = `${titleText} • Двойной клик: полный экран`;

    win.document.body.appendChild(vid);
    win.document.body.appendChild(hint);

    popoutWinRef.current = win;
    popoutVideoRef.current = vid;
    setPoppedOut(true);

    win.addEventListener('beforeunload', () => {
      popoutWinRef.current = null;
      popoutVideoRef.current = null;
      setPoppedOut(false);
    });
  };

  const closePopout = () => {
    if (popoutWinRef.current && !popoutWinRef.current.closed) {
      popoutWinRef.current.close();
    }
    popoutWinRef.current = null;
    popoutVideoRef.current = null;
    setPoppedOut(false);
  };

  return (
    <div
      className={`stream-stage ${compact ? 'compact' : ''} ${isFullscreen ? 'is-fullscreen' : ''} ${toolbarHidden ? 'toolbar-hidden' : ''}`}
      ref={containerRef}
      onMouseMove={handleMouseMoveInStage}
    >
      <div className="stream-toolbar">
        <div className="stream-title">
          <span className="live-pill">LIVE</span>
          <strong>{streamerName}</strong>
          {streamTitle && <span className="stream-game-name" title={streamTitle}>{streamTitle}</span>}
          {isLocal && <span className="muted-tag">(ваша)</span>}
          {devMode && resolutionLabel && (
            <span className="res-pill">
              {resolutionLabel}
              {fpsLabel !== null ? ` • ${fpsLabel} FPS` : ''}
              {!compact && bitrateKbps ? ` • ${(bitrateKbps / 1000).toFixed(1)} Мбит` : ''}
            </span>
          )}
        </div>
        <div className="stream-controls">
          {!isLocal && (
            <div className="stream-vol">
              <button
                type="button"
                className="icon-btn"
                onClick={() => onVolumeChange('toggle')}
                aria-label="Звук трансляции"
                data-tip="Звук трансляции"
                data-tip-pos="bottom"
              >
                {volumePct === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
              </button>
              <input
                type="range"
                min={0}
                max={200}
                value={volumePct}
                onChange={(e) => onVolumeChange(Number(e.target.value))}
                aria-label={`Громкость трансляции: ${volumePct}%`}
                title={`Громкость трансляции: ${volumePct}%`}
              />
              <span className="vol-label">{volumePct}%</span>
            </div>
          )}
          <div className="stream-btn-group">
            {!isLocal && onQualityChange && (
              <button
                type="button"
                className={`stream-quality-btn ${qualityMode !== 'auto' ? 'active' : ''}`}
                onClick={() => {
                  const next = QUALITY_ORDER[(QUALITY_ORDER.indexOf(qualityMode) + 1) % QUALITY_ORDER.length];
                  onQualityChange(next);
                }}
                aria-label={`Качество: ${QUALITY_FULL[qualityMode]}`}
                data-tip={`Качество: ${QUALITY_FULL[qualityMode]}`}
                data-tip-pos="bottom"
              >
                {QUALITY_LABEL[qualityMode]}
              </button>
            )}
            {devMode && (
            <button
              type="button"
              className={`icon-btn ${showStats ? 'active' : ''}`}
              onClick={() => setShowStats((v) => !v)}
              aria-label="Статистика видеопотока"
              data-tip="Статистика потока"
              data-tip-pos="bottom"
            >
              <Info size={15} />
            </button>
            )}
            <button
              type="button"
              className={`icon-btn ${poppedOut ? 'active' : ''}`}
              onClick={poppedOut ? closePopout : openPopout}
              aria-label={poppedOut ? 'Вернуть в главное окно' : 'Вынести в отдельное окно'}
              data-tip={poppedOut ? 'Вернуть в окно' : 'В отдельное окно'}
              data-tip-pos="bottom"
            >
              <ExternalLink size={15} />
            </button>
            {!poppedOut && videoTrack && <>
              {zoom.scale > 1 && <>
                <button type="button" className="icon-btn" aria-label="Уменьшить" onClick={() => zoom.change(-.5)}><ZoomOut size={15}/></button>
                <button type="button" className="zoom-reset" aria-label="Сбросить масштаб" onClick={zoom.reset}>{Math.round(zoom.scale * 100)}%</button>
              </>}
              <button type="button" className="icon-btn" aria-label="Увеличить" data-tip="Увеличить · Ctrl + колесо" disabled={zoom.scale >= 4} onClick={() => zoom.change(.5)}><ZoomIn size={15}/></button>
            </>}
            <button
              type="button"
              className="icon-btn"
              disabled={poppedOut}
              onClick={() => setFillMode((v) => !v)}
              aria-label={fillMode ? 'По размеру окна' : 'Заполнить кадр'}
              data-tip={fillMode ? 'По размеру окна' : 'Заполнить кадр'}
              data-tip-pos="bottom"
            >
              {fillMode ? <Shrink size={15} /> : <Expand size={15} />}
            </button>
            <button
              type="button"
              className="icon-btn"
              disabled={poppedOut}
              onClick={toggleFullscreen}
              aria-label={isFullscreen ? 'Выйти из полного экрана' : 'Во весь экран'}
              data-tip={isFullscreen ? 'Выйти из полного экрана' : 'Во весь экран'}
              data-tip-pos="bottom"
            >
              {isFullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </button>
            <button
              type="button"
              className="icon-btn danger"
              onClick={() => {
                closePopout();
                onClose();
              }}
              aria-label="Закрыть просмотр"
              data-tip="Закрыть просмотр"
              data-tip-pos="bottom"
              data-tip-align="end"
            >
              <X size={16} />
            </button>
          </div>
        </div>
      </div>

      {fsError && <button className="error-box" onClick={() => setFsError(false)}>Не удалось переключить полный экран. Закрыть</button>}
      <div className="stream-video-wrap" {...zoom.props} onDoubleClick={() => !poppedOut && void toggleFullscreen()}>
        {devMode && showStats && (
          <div className="stream-stats-hud">
            <div><span>Кодек</span><strong>{telemetry?.codec || '—'}</strong></div>
            {!isLocal && <div><span>Режим</span><strong>{QUALITY_FULL[qualityMode]}</strong></div>}
            <div>
              <span>Кадр</span>
              <strong>
                {telemetry?.width && telemetry?.height
                  ? `${telemetry.width}×${telemetry.height}`
                  : resolutionLabel || '—'}
                {telemetry?.fps !== null && telemetry?.fps !== undefined
                  ? ` @ ${telemetry.fps} FPS`
                  : fpsLabel !== null
                    ? ` @ ${fpsLabel} FPS`
                    : ''}
              </strong>
            </div>
            <div>
              <span>Битрейт</span>
              <strong>
                {telemetry?.bitrateKbps !== null && telemetry?.bitrateKbps !== undefined
                  ? `${(telemetry.bitrateKbps / 1000).toFixed(2)} Мбит/с`
                  : '—'}
              </strong>
            </div>
            {!isLocal && (
              <div>
                <span>Потери / Джиттер</span>
                <strong>
                  {telemetry?.packetLossPct !== null && telemetry?.packetLossPct !== undefined
                    ? `${telemetry.packetLossPct}%`
                    : '0%'}{' '}
                  / {telemetry?.jitterMs !== null && telemetry?.jitterMs !== undefined ? `${telemetry.jitterMs} мс` : '—'}
                </strong>
              </div>
            )}
          </div>
        )}

        {poppedOut ? (
          <div className="popout-placeholder">
            <ExternalLink size={24} color="#818cf8" />
            <strong>Показ открыт в отдельном окне</strong>
            <button type="button" className="btn-ghost btn-xs" onClick={closePopout}>
              <CornerDownLeft size={14} /> Вернуть сюда
            </button>
          </div>
        ) : videoTrack ? (
          <video ref={videoRef} autoPlay playsInline muted className={fillMode ? 'fill' : ''} />
        ) : (
          <div className="empty-hint">Подключение к видеопотоку...</div>
        )}
      </div>
    </div>
  );
};
