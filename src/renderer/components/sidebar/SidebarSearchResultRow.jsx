import { PaneActivitySphere } from '../icons/PaneActivitySphere.jsx';

export function SidebarSearchResultRow({ row, active, keyboardActive, busy, resultId, onActivate, onOpen }) {
  return (
    <li role="presentation">
      <button
        type="button"
        id={resultId}
        role="option"
        tabIndex={-1}
        aria-selected={active}
        aria-current={row.chat.isCurrent ? 'true' : undefined}
        disabled={busy}
        title={busy ? 'Stop the running turn before switching chats' : row.chat.title}
        className={'sidebar-search-result' + (active ? ' active' : '') + (keyboardActive ? ' keyboard-active' : '')}
        onMouseMove={onActivate}
        onPointerDown={(event) => event.preventDefault()}
        onClick={onOpen}
      >
        {row.chat.busy ? (
          <PaneActivitySphere className="chat-badge-sphere search-result-sphere" />
        ) : (
          <span className="chat-badge chat-badge-idle" aria-hidden="true" />
        )}
        <span className="sidebar-search-result-body">
          <span className="sidebar-search-result-title">{row.chat.title}</span>
          <span className="sidebar-search-result-meta">{row.project.title}</span>
          {row.snippet && <span className="sidebar-search-result-snippet">{row.snippet}</span>}
        </span>
      </button>
    </li>
  );
}
