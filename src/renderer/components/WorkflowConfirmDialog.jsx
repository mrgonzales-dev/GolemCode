import { CircleAlert } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';

export function WorkflowConfirmDialog({ title, description, confirmLabel, onCancel, onConfirm }) {
  const id = useId();
  const ref = useRef(null);
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  useLayoutEffect(() => {
    const modal = ref.current;
    const opener = document.activeElement;
    modal.showModal();
    modal.querySelector('button').focus();
    return () => {
      modal.close();
      queueMicrotask(() => {
        if (modal.isConnected || !document.querySelector('.wm')) return;
        if (opener?.isConnected && !opener.disabled && opener.offsetWidth) opener.focus();
        else document.querySelector('.wm-new, .wm-name, .wm-empty button')?.focus();
      });
    };
  }, []);
  useLayoutEffect(() => {
    if (error) ref.current.querySelector('button').focus();
  }, [error]);
  async function confirm() {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError('');
    try {
      await onConfirm();
    } catch (e) {
      inFlight.current = false;
      setError(e.message || 'Could not complete this action. Try again.');
      setPending(false);
    }
  }
  return (
    <dialog
      ref={ref}
      className="workflow-confirm"
      aria-labelledby={id}
      aria-describedby={id + '-description'}
      aria-busy={pending}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!inFlight.current) onCancel();
      }}
    >
      <CircleAlert size={22} aria-hidden="true" />
      <h3 id={id}>{title}</h3>
      <p id={id + '-description'}>{description}</p>
      {error && <p role="alert">{error}</p>}
      <div>
        <button type="button" disabled={pending} onClick={() => !inFlight.current && onCancel()}>
          Cancel
        </button>
        <button type="button" disabled={pending} className="workflow-save" onClick={confirm}>
          {pending ? 'Working…' : confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
