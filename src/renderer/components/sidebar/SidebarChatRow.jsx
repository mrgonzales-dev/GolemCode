import { useEffect, useRef, useState } from 'react';
import { Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { formatCreatedAge, formatDate, formatTime, formatWorkingDuration } from '../../lib/format.js';
import { chatRowStatus, titleRegenerationAction } from '../../lib/sidebarTitle.js';

function CreatedAge({ created }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [created]);
  return formatCreatedAge(created, now);
}

function WorkingDuration({ startedAt }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [startedAt]);
  return formatWorkingDuration(now - startedAt);
}

export function SidebarChatRow({
  chat,
  isCurrent,
  busy,
  onOpen,
  onRename,
  onRegenerateTitle,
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
  const status = chatRowStatus(chat);
  const titleAction = titleRegenerationAction(chat);
  const createdAt = chat.created ?? chat.updated;
  const workingSince = Number.isFinite(chat.workingSince) ? chat.workingSince : chat.updated;
  const createdTitle = Number.isFinite(Number(createdAt))
    ? `Created ${formatDate(createdAt)} at ${formatTime(createdAt)}`
    : undefined;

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
      {status === 'working' || !onRegenerateTitle ? (
        <span className="chat-status-slot" aria-hidden="true">
          <span className={'chat-badge ' + (status === 'working' ? 'chat-badge-working' : 'chat-badge-idle')} />
        </span>
      ) : (
        <button
          type="button"
          className={'chat-status-slot chat-status-button' + (status === 'regenerating' ? ' regenerating' : '')}
          aria-label={titleAction.ariaLabel}
          title={titleAction.title}
          disabled={titleAction.disabled}
          onClick={() => onRegenerateTitle(chat.id)}
        >
          <span className="chat-badge chat-badge-idle" aria-hidden="true" />
          <RefreshCw className="chat-status-icon" size={11} aria-hidden="true" />
        </button>
      )}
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
        <span className="chat-row-body">
          <span className="chat-title">{chat.title}</span>
          <span className="chat-meta">
            {status === 'working' ? (
              <span className="chat-working">
                <span className="chat-working-label shimmer-text" role="status">
                  Working
                </span>
                {Number.isFinite(workingSince) && (
                  <span className="chat-working-duration" aria-hidden="true">
                    <WorkingDuration startedAt={workingSince} />
                  </span>
                )}
              </span>
            ) : status === 'regenerating' ? (
              <span className="chat-working">
                <span className="chat-working-label shimmer-text" role="status">
                  Regenerating title
                </span>
              </span>
            ) : (
              <span className="chat-created" title={createdTitle}>
                Created <CreatedAge created={createdAt} />
              </span>
            )}
          </span>
        </span>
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
