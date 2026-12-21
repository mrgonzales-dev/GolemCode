import { Search, X } from 'lucide-react';

export function SidebarSearchField({
  inputRef,
  query,
  activeResultId,
  resultsVisible,
  onChange,
  onFocus,
  onKeyDown,
  onClear,
}) {
  return (
    <div className="sidebar-search-field">
      <Search size={14} className="sidebar-search-icon" aria-hidden="true" />
      <input
        ref={inputRef}
        type="search"
        className="sidebar-search-input"
        value={query}
        placeholder="Search"
        aria-label="Search chats"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={resultsVisible}
        aria-controls={resultsVisible ? 'sidebar-search-results' : undefined}
        aria-activedescendant={activeResultId ?? undefined}
        onChange={(event) => onChange(event.target.value)}
        onFocus={onFocus}
        onKeyDown={onKeyDown}
      />
      {query.length > 0 && (
        <button
          type="button"
          className="sidebar-search-clear"
          aria-label="Clear chat search"
          title="Clear search"
          onPointerDown={(event) => event.preventDefault()}
          onClick={onClear}
        >
          <X size={12} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
