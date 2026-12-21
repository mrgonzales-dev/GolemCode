import { ArrowUpLeft } from 'lucide-react';
import { SidebarSearchResultRow } from './SidebarSearchResultRow.jsx';

export function SidebarSearchPanel({
  mode,
  status,
  rows = [],
  recents = [],
  activeKey,
  keyboardHighlight,
  busy,
  clearHistoryRef,
  onHighlight,
  onSelectRecent,
  onOpenResult,
  onClearHistory,
}) {
  if (mode === 'recents') {
    return (
      <>
        <ul id="sidebar-search-results" role="listbox" aria-label="Recent searches" className="sidebar-recent-list">
          {recents.map((query, index) => {
            const active = activeKey === 'recent:' + query;
            return (
              <li key={query} role="presentation">
                <button
                  type="button"
                  id={'sidebar-search-result-' + index}
                  role="option"
                  tabIndex={-1}
                  aria-selected={active}
                  className={'sidebar-recent-row' + (active ? ' active' : '')}
                  onMouseMove={() => onHighlight('recent:' + query)}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => onSelectRecent(query)}
                >
                  <span className="sidebar-recent-query">{query}</span>
                  <ArrowUpLeft size={14} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
        <button
          ref={clearHistoryRef}
          type="button"
          className="sidebar-search-clear-history"
          onPointerDown={(event) => event.preventDefault()}
          onClick={onClearHistory}
        >
          Clear search history
        </button>
      </>
    );
  }

  if (status === 'loading') {
    return (
      <p role="status" className="sidebar-search-status">
        Searching chats…
      </p>
    );
  }
  if (status === 'error') {
    return (
      <p role="status" className="sidebar-search-status">
        Couldn&apos;t search chats
      </p>
    );
  }
  if (rows.length === 0) {
    return (
      <p role="status" className="sidebar-search-status">
        No chats found
      </p>
    );
  }
  return (
    <ul id="sidebar-search-results" role="listbox" aria-label="Chat search results" className="sidebar-search-results">
      {rows.map((row, index) => {
        const active = activeKey === 'chat:' + row.chat.id;
        return (
          <SidebarSearchResultRow
            key={row.chat.id}
            row={row}
            active={active}
            keyboardActive={active && keyboardHighlight}
            busy={busy}
            resultId={'sidebar-search-result-' + index}
            onActivate={() => onHighlight('chat:' + row.chat.id)}
            onOpen={() => onOpenResult(row)}
          />
        );
      })}
    </ul>
  );
}
