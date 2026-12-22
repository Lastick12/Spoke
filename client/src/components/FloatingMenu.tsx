import React, { useLayoutEffect, useRef, useState } from 'react';

interface FloatingMenuProps {
  x: number;
  y: number;
  className?: string;
  onClick?: (e: React.MouseEvent<HTMLDivElement>) => void;
  children: React.ReactNode;
}

const EDGE_MARGIN = 8;

export function FloatingMenu({ x, y, className = 'context-menu', onClick, children }: FloatingMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; ready: boolean }>({
    left: Math.max(EDGE_MARGIN, Math.min(x, window.innerWidth - 260)),
    top: Math.max(EDGE_MARGIN, Math.min(y, window.innerHeight - 160)),
    ready: false,
  });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const clamp = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const w = el.offsetWidth || el.getBoundingClientRect().width || 248;
      const h = el.offsetHeight || el.getBoundingClientRect().height || 160;
      const rawLeft = x + w + EDGE_MARGIN <= vw ? x : Math.min(x - w, vw - w - EDGE_MARGIN);
      const left = Math.max(EDGE_MARGIN, Math.min(rawLeft, vw - w - EDGE_MARGIN));
      const rawTop = y + h + EDGE_MARGIN <= vh ? y : vh - h - EDGE_MARGIN;
      const top = Math.max(EDGE_MARGIN, Math.min(rawTop, vh - h - EDGE_MARGIN));
      setPos(prev => (prev.left === left && prev.top === top && prev.ready ? prev : { left, top, ready: true }));
    };
    clamp();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(clamp) : null;
    ro?.observe(el);
    const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(clamp) : null;
    mo?.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] });
    el.addEventListener('toggle', clamp, true);
    window.addEventListener('resize', clamp);
    return () => {
      ro?.disconnect();
      mo?.disconnect();
      el.removeEventListener('toggle', clamp, true);
      window.removeEventListener('resize', clamp);
    };
  }, [x, y]);

  return (
    <div
      ref={ref}
      role="menu"
      className={className}
      style={{ left: pos.left, top: pos.top, visibility: pos.ready ? 'visible' : 'hidden' }}
      onClick={onClick}
    >
      {children}
    </div>
  );
}
