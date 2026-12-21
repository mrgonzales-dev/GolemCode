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
        <Pencil size={11} className="draft-icon" aria-hidden="true" />
        <span className="chat-title">{preview}</span>
      </button>
    </div>
  );
}
