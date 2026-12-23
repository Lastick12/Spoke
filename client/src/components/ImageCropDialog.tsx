import React, { useEffect, useRef, useState } from 'react';
import { RotateCcw, X } from 'lucide-react';
import { cropAvatar } from '../imageAssets';
import { Dialog } from './Dialog';

const PREVIEW_SIZE = 320;

export function ImageCropDialog({ file, onCancel, onDone }: {
  file: File;
  onCancel: () => void;
  onDone: (avatar: string) => void;
}) {
  const [url, setUrl] = useState('');
  const [source, setSource] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const drag = useRef<{ id: number; x: number; y: number; ox: number; oy: number }>();

  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);

  const baseScale = source.width ? Math.max(PREVIEW_SIZE / source.width, PREVIEW_SIZE / source.height) : 1;
  const scale = baseScale * zoom;
  const width = source.width * scale;
  const height = source.height * scale;
  const left = PREVIEW_SIZE / 2 + offset.x - width / 2;
  const top = PREVIEW_SIZE / 2 + offset.y - height / 2;
  const limit = (value: { x: number; y: number }, nextScale = scale) => ({
    x: Math.max(-(source.width * nextScale - PREVIEW_SIZE) / 2, Math.min((source.width * nextScale - PREVIEW_SIZE) / 2, value.x)),
    y: Math.max(-(source.height * nextScale - PREVIEW_SIZE) / 2, Math.min((source.height * nextScale - PREVIEW_SIZE) / 2, value.y)),
  });

  const confirm = async () => {
    if (!source.width || busy) return;
    setBusy(true);
    setError('');
    try {
      const size = PREVIEW_SIZE / scale;
      const encoded = await cropAvatar(file, { x: -left / scale, y: -top / scale, size });
      onDone(encoded.base64);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось обработать изображение.');
      setBusy(false);
    }
  };

  return <Dialog onClose={() => { if (!busy) onCancel(); }}>
    <section className="modal avatar-crop-dialog">
      <header className="modal-header"><div><h2 id="dialog-title">Кадрирование аватара</h2><p>Переместите изображение и выберите масштаб</p></div>
        <button type="button" className="icon-btn" disabled={busy} onClick={onCancel} title="Закрыть"><X size={18}/></button></header>
      <div className="modal-body">
        <div className={`avatar-crop-preview ${drag.current ? 'dragging' : ''}`}
          onPointerDown={event => {
            if (event.button !== 0 || busy) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, ox: offset.x, oy: offset.y };
          }}
          onPointerMove={event => {
            const start = drag.current;
            if (!start || start.id !== event.pointerId) return;
            setOffset(limit({ x: start.ox + event.clientX - start.x, y: start.oy + event.clientY - start.y }));
          }}
          onPointerUp={event => { if (drag.current?.id === event.pointerId) drag.current = undefined; }}
          onPointerCancel={() => { drag.current = undefined; }}>
          {url && <img src={url} alt="Предпросмотр аватара" draggable={false} style={{ width, height, left, top }}
            onLoad={event => {
              const image = event.currentTarget;
              setSource({ width: image.naturalWidth, height: image.naturalHeight });
              setZoom(1);
              setOffset({ x: 0, y: 0 });
            }}/>} 
        </div>
        <div className="avatar-crop-zoom"><span>Масштаб</span><input type="range" aria-label="Масштаб изображения" min="1" max="4" step="0.01" value={zoom} disabled={!source.width || busy}
          onChange={event => {
            const next = Number(event.target.value);
            setZoom(next);
            setOffset(limit(offset, baseScale * next));
          }}/><button type="button" className="icon-btn" title="Сбросить кадрирование" disabled={busy}
            onClick={() => { setZoom(1); setOffset({ x: 0, y: 0 }); }}><RotateCcw size={17}/></button></div>
        <p className="help-text">Итоговый аватар: 256 × 256 WebP, до 64 КБ.</p>
        {error && <div className="error-box">{error}</div>}
      </div>
      <footer className="modal-footer"><button type="button" className="btn-ghost" disabled={busy} onClick={onCancel}>Отмена</button>
        <button type="button" className="btn-primary" data-crop-confirm disabled={!source.width || busy} onClick={() => void confirm()}>{busy ? 'Обработка…' : 'Применить'}</button></footer>
    </section>
  </Dialog>;
}
