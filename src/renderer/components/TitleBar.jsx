import { Folder, Minus, Plus, Square, X } from 'lucide-react';
import { formatDirectory } from '../lib/format.js';
import { HistoryRow } from './HistoryRow.jsx';
import { IconButton } from './IconButton.jsx';

export function TitleBar({
  menuOpen,
  menuRef,
  onToggleMenu,
  onCloseMenu,
  busy,
  current,
  chats,
  backgroundCompaction,
  followUpBehavior,
  onNewChat,
  onChooseWorkspace,
  onToggleBackgroundCompaction,
  onToggleFollowUps,
  onOpenChat,
  onRenameChat,
  onRemoveChat,
  onMinimize,
  onMaximize,
  onClose,
}) {
  return (
    <header
      className="titlebar"
      onDoubleClick={(event) => {
        if (!event.target.closest('button')) onMaximize();
      }}
    >
      <div className="history-wrap" ref={menuRef}>
        <button
          type="button"
          className="wordmark"
          aria-expanded={menuOpen}
          aria-label="GOLEM CODE"
          onClick={onToggleMenu}
        >
          GOLEM CODE
        </button>
        {menuOpen && (
          <div className="history-popover" aria-label="Chat actions">
            <button
              type="button"
              className="history-link"
              disabled={busy}
              onClick={() => {
                onCloseMenu();
                onNewChat();
              }}
            >
              <span>
                <Plus size={14} /> New chat
              </span>
            </button>
            <button
              type="button"
              className="history-link"
              disabled={busy}
              onClick={() => {
                onCloseMenu();
                onChooseWorkspace();
              }}
            >
              <span>
                <Folder size={14} /> Choose workspace
              </span>
              <small>{formatDirectory(current?.directory)}</small>
            </button>
            {backgroundCompaction?.supported && (
              <button
                className="history-link"
                type="button"
                aria-pressed={backgroundCompaction.enabled}
                onClick={onToggleBackgroundCompaction}
                title="Applies the next time GolemCode starts OpenCode"
              >
                <span>Background compaction</span>
                <small>{backgroundCompaction.enabled ? 'Allowed' : 'Off'}</small>
              </button>
            )}
            <button
              className="history-link"
              type="button"
              onClick={onToggleFollowUps}
              title="Messages sent while a turn is running: steer the current turn or queue behind it"
            >
              <span>Follow-ups</span>
              <small>{followUpBehavior === 'queue' ? 'Queue' : 'Steer'}</small>
            </button>
            <strong>Chat history</strong>
            {!chats.length && <p>No conversations yet.</p>}
            {chats.map((chat) => (
              <HistoryRow
                key={chat.id}
                chat={chat}
                isCurrent={current?.id === chat.id}
                disabled={busy}
                onOpen={() => {
                  onCloseMenu();
                  onOpenChat(chat.id);
                }}
                onRename={onRenameChat}
                onRemove={onRemoveChat}
              />
            ))}
          </div>
        )}
      </div>
      <div className="window-controls">
        <IconButton label="Minimize" onClick={onMinimize}>
          <Minus size={15} />
        </IconButton>
        <IconButton label="Maximize or restore" onClick={onMaximize}>
          <Square size={11} />
        </IconButton>
        <IconButton label="Close window" className="close-window" onClick={onClose}>
          <X size={15} />
        </IconButton>
      </div>
    </header>
  );
}
