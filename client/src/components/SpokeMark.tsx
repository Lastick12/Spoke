import React from 'react';

export function SpokeMark({ className, title }: { className?: string; title?: string }) {
  return <svg className={className} viewBox="0 0 512 512" role={title ? 'img' : undefined} aria-hidden={title ? undefined : true}>
    {title && <title>{title}</title>}
    <g transform="rotate(38 256 256)">
      <path d="M256 256c-39-55-78-91-119-74-49 20-55 91-17 126 34 31 75 7 103-26l66-76c33-38 76-45 105-12 35 40 17 105-28 122-40 15-76-21-110-60Z"
        fill="none" stroke="currentColor" strokeWidth="42" strokeLinecap="round" strokeLinejoin="round"/>
    </g>
  </svg>;
}
