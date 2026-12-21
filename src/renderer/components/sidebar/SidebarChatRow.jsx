import { useEffect, useRef, useState } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import { formatDate } from '../../lib/format.js';

export function SidebarChatRow({
  chat,
  isCurrent,
  busy,
  onOpen,
  onRename,
  onRemove,
  dragging = false,
  dropPlacement = null,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop,
}) {
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(chat.title);
  const [confirming, setConfirming] = useState(false);
  const confirmTimer = useRef(null);
  const rowRef = useRef(null);
  useEffect(() => () => clearTimeout(confirmTimer.current), []);

  useEffect(() => {
    if (!confirming) return undefined;
    const onPointerDown = (event) => {
      if (!rowRef.current?.contains(event.target)) {
        clearTimeout(confirmTimer.current);
        setConfirming(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [confirming]);

  const armDelete = () => {
    if (!confirming) {
      setConfirming(true);
      clearTimeout(confirmTimer.current);
      confirmTimer.current = setTimeout(() => setConfirming(false), 3500);
      return;
    }
    clearTimeout(confirmTimer.current);
    setConfirming(false);
    onRemove(chat.id);
  };

  const commitRename = () => {
    setEditing(false);
    const title = draftTitle.trim();
    if (title && title !== chat.title) onRename(chat.id, title);
  };

  if (editing) {
    return (
      <div className="sidebar-chat-row editing">
        <input
          autoFocus
          className="sidebar-edit-input"
          value={draftTitle}
          aria-label="Chat name"
          onChange={(event) => setDraftTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commitRename();
            if (event.key === 'Escape') {
              setDraftTitle(chat.title);
              setEditing(false);
            }
          }}
          onBlur={commitRename}
        />
      </div>
    );
  }

  const removeDisabled = busy && isCurrent;

  return (
    <div
      ref={rowRef}
      className={
        'sidebar-chat-row' +
        (isCurrent ? ' current' : '') +
        (confirming ? ' confirming' : '') +
        (dragging ? ' dragging' : '') +
        (dropPlacement ? ' drop-' + dropPlacement : '')
      }
      onBlur={(event) => {
        if (confirming && !event.currentTarget.contains(event.relatedTarget)) {
          clearTimeout(confirmTimer.current);
          setConfirming(false);
        }
      }}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <button
        type="button"
        className="sidebar-chat-open"
        disabled={busy}
        draggable
        aria-current={isCurrent ? 'true' : undefined}
        title={busy ? 'Stop the running turn before switching chats' : chat.title}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onClick={() => onOpen(chat.id)}
      >
        <span className="chat-title">{chat.title}</span>
        <time className="chat-time">{formatDate(chat.updated)}</time>
      </button>
      <span className="sidebar-row-actions">
        <button
          type="button"
          className="sidebar-row-action"
          aria-label={'Rename ' + chat.title}
          title="Rename"
          onClick={() => {
            setDraftTitle(chat.title);
            setEditing(true);
          }}
        >
          <Pencil size={11} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={'sidebar-row-action' + (confirming ? ' confirm' : '')}
          aria-label={confirming ? 'Confirm delete' : 'Delete chat'}
          title={
            removeDisabled
              ? 'Stop the running turn before deleting this chat'
              : confirming
                ? 'Click again to delete'
                : 'Delete'
          }
          disabled={removeDisabled}
          onClick={armDelete}
        >
          {confirming ? 'Delete?' : <Trash2 size={11} aria-hidden="true" />}
        </button>
      </span>
    </div>
  );
}
