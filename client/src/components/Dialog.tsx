import React, { useLayoutEffect, useRef } from 'react';

// Native modal focus containment, Escape handling and focus return.
export function Dialog({ children, onClose, capturingKey }: React.PropsWithChildren<{
  onClose: () => void; capturingKey?: boolean;
}>) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = ref.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby="dialog-title" className="modal-backdrop"
      onCancel={event => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        if (!capturingKey) onClose();
      }}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      {children}
    </dialog>
  );
}
