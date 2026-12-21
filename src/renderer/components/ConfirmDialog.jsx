import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export function ConfirmDialog({
  title,
  message,
  busy = false,
  confirmLabel = 'Delete',
  cancelLabel = 'Cancel',
  onConfirm,
  onCancel,
}) {
  const cancelRef = useRef(null);
  const onCancelRef = useRef(onCancel);
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const titleId = useId();
  const messageId = useId();

  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    const previous = document.activeElement;
    cancelRef.current?.focus();
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || pendingRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      onCancelRef.current?.();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  const handleConfirm = async () => {
    if (busy || pending) return;
    pendingRef.current = true;
    setPending(true);
    try {
      await onConfirm?.();
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  return createPortal(
    <div
      className="confirm-dialog-backdrop"
      onKeyDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !pending) onCancel?.();
      }}
    >
      <div
        className="confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={messageId}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2 id={titleId}>{title}</h2>
        <p id={messageId}>{message}</p>
        <div className="confirm-dialog-actions">
          <button type="button" ref={cancelRef} disabled={pending} onClick={onCancel}>
            {cancelLabel}
          </button>
          <button type="button" className="confirm-dialog-danger" disabled={busy || pending} onClick={handleConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
