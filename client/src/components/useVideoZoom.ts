import { useEffect, useRef, useState, type PointerEvent } from 'react';

// Move the element in CSS pixels. Clamp after a resize or fullscreen change.
export function useVideoZoom(track: unknown) {
  const view = useRef<HTMLDivElement>(null);
  const position = useRef({ scale: 1, x: 0, y: 0 });
  const drag = useRef<{ id: number; x: number; y: number }>();
  const [scale, setScale] = useState(1);

  function apply(next: number, x: number, y: number) {
    const el = view.current;
    if (!el) return;
    const clamp = (v: number, size: number) => {
      const bound = (next - 1) * size / 2;
      return Math.max(-bound, Math.min(bound, v));
    };
    const pos = { scale: next, x: clamp(x, el.clientWidth), y: clamp(y, el.clientHeight) };
    position.current = pos;
    el.style.setProperty('--video-transform', 'translate(' + pos.x + 'px,' + pos.y + 'px) scale(' + next + ')');
    setScale(next);
  }
  function change(amount: number, x = 0, y = 0) {
    const p = position.current;
    const next = Math.max(1, Math.min(4, p.scale + amount));
    apply(next, x - (x - p.x) * next / p.scale, y - (y - p.y) * next / p.scale);
  }
  useEffect(() => {
    const el = view.current;
    if (!el) return;
    apply(1, 0, 0);
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !document.fullscreenElement) return;
      event.preventDefault();
      const bounds = el.getBoundingClientRect();
      change(-Math.sign(event.deltaY) * .25, event.clientX - bounds.left - bounds.width/2,
        event.clientY - bounds.top - bounds.height/2);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    const observer = new ResizeObserver(() => {
      const {scale,x,y} = position.current;
      apply(scale,x,y);
    });
    observer.observe(el);
    return () => { observer.disconnect(); el.removeEventListener('wheel', wheel); };
  }, [track]);
  return { scale, change, reset: () => apply(1, 0, 0), props: {
    ref: view,
    'data-zoomed': scale > 1,
    onPointerDown(e: PointerEvent<HTMLDivElement>) {
      if (e.button || scale <= 1) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { id: e.pointerId, x: e.clientX - position.current.x, y: e.clientY - position.current.y };
    },
    onPointerMove(e: PointerEvent<HTMLDivElement>) {
      const d = drag.current;
      if (d && d.id === e.pointerId) apply(position.current.scale, e.clientX - d.x, e.clientY - d.y);
    },
    onLostPointerCapture() { drag.current = undefined; }
  } };
}
