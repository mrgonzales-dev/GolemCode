import { Pencil } from 'lucide-react';

export function SidebarDraftRow({ draft, preview, isCurrent, busy, onOpen }) {
  return (
    <div className={'sidebar-chat-row sidebar-draft-row' + (isCurrent ? ' current' : '')}>
      <button
        type="button"
        className="sidebar-chat-open"
        disabled={busy}
        aria-current={isCurrent ? 'true' : undefined}
        title={busy ? 'Stop the running turn before switching chats' : preview}
        onClick={() => onOpen(draft.id)}
      >
        <span className="chat-badge chat-badge-draft" aria-hidden="true">
          <Pencil size={9} />
        </span>
        <span className="chat-row-body">
          <span className="chat-title">{preview}</span>
          <span className="chat-meta">
            <span className="chat-draft-label">Draft</span>
          </span>
        </span>
      </button>
    </div>
  );
}
