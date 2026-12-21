import { useEffect, useRef, useState } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import { formatDate, formatDirectory } from '../lib/format.js';

export function HistoryRow({ chat, isCurrent, disabled, onOpen, onRename, onRemove }) {
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(chat.title);
  const [confirming, setConfirming] = useState(false);
  const confirmTimer = useRef(null);
  useEffect(() => () => clearTimeout(confirmTimer.current), []);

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
      <div className="history-row editing">
        <input
          autoFocus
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

  return (
    <div className={'history-row' + (isCurrent ? ' current' : '')}>
      <button type="button" className="history-open" disabled={disabled} aria-current={isCurrent} onClick={onOpen}>
        <span>
          {chat.title}
          <small>{formatDirectory(chat.directory)}</small>
        </span>
        <time>{formatDate(chat.updated)}</time>
      </button>
      <span className="history-actions">
        <button
          type="button"
          aria-label={'Rename ' + chat.title}
          title="Rename"
          onClick={() => {
            setDraftTitle(chat.title);
            setEditing(true);
          }}
        >
          <Pencil size={12} />
        </button>
        <button
          type="button"
          className={confirming ? 'confirm' : ''}
          aria-label={confirming ? 'Confirm delete' : 'Delete chat'}
          title={confirming ? 'Click again to delete' : 'Delete'}
          onClick={armDelete}
        >
          {confirming ? 'Delete?' : <Trash2 size={12} />}
        </button>
      </span>
    </div>
  );
}
