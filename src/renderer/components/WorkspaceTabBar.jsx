import { useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { tabDisplayTitle } from '../lib/workspacePanes.js';

export function WorkspaceTabBar({ layout, threadsById, onActivateTab, onRenameTab, onNewTab, onCloseTab }) {
  const [editingId, setEditingId] = useState(null);
  const [draft, setDraft] = useState('');
  const blurSkipRef = useRef(false);
  const tabs = layout?.tabs ?? [];
  const activeTabId = layout?.activeTabId;

  function startRename(event, tab, displayTitle) {
    event.stopPropagation();
    blurSkipRef.current = false;
    setEditingId(tab.id);
    setDraft(tab.title || displayTitle);
  }

  function commitRename(tab) {
    if (blurSkipRef.current) {
      blurSkipRef.current = false;
      return;
    }
    if (editingId !== tab.id) return;
    blurSkipRef.current = true;
    setEditingId(null);
    const next = draft.trim();
    if (next !== (tab.title ?? '')) onRenameTab?.(tab.id, next);
  }

  function cancelRename() {
    blurSkipRef.current = true;
    setEditingId(null);
  }

  return (
    <div className="workspace-tabs">
      <div className="workspace-tab-list" role="tablist" aria-label="Workspace tabs">
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          const displayTitle = tabDisplayTitle(tab, threadsById);
          const editing = editingId === tab.id;
          return (
            <div key={tab.id} className={'workspace-tab' + (active ? ' active' : '') + (editing ? ' editing' : '')}>
              {editing ? (
                <input
                  autoFocus
                  className="workspace-tab-input"
                  aria-label={`Rename tab ${displayTitle}`}
                  maxLength={60}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      event.stopPropagation();
                      commitRename(tab);
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      event.stopPropagation();
                      cancelRename();
                    }
                  }}
                  onBlur={() => commitRename(tab)}
                />
              ) : (
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className="workspace-tab-button"
                  title={`${displayTitle} — double-click to rename`}
                  onClick={() => onActivateTab?.(tab.id)}
                  onDoubleClick={(event) => startRename(event, tab, displayTitle)}
                >
                  {displayTitle}
                </button>
              )}
              {tabs.length > 1 && !editing && (
                <button
                  type="button"
                  className="workspace-tab-close"
                  aria-label={`Close tab ${displayTitle}`}
                  title="Close tab"
                  onClick={(event) => {
                    event.stopPropagation();
                    onCloseTab?.(tab.id);
                  }}
                >
                  <X size={11} aria-hidden="true" />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <button
        type="button"
        className="workspace-tab-add"
        aria-label="New tab"
        title="New tab"
        onClick={() => onNewTab?.()}
      >
        <Plus size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
