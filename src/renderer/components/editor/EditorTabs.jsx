import { PanelLeft, X } from 'lucide-react';
import { IconButton } from '../IconButton.jsx';

export function EditorTabs({ tabs, activePath, onSelect, onClose, explorerOpen, onToggleExplorer }) {
  return (
    <div className="editor-tabs">
      <IconButton
        label="Toggle file explorer"
        className="editor-files-toggle"
        aria-pressed={explorerOpen}
        onClick={onToggleExplorer}
      >
        <PanelLeft size={14} aria-hidden="true" />
      </IconButton>
      <div className="editor-tab-list" role="tablist" aria-label="Open files">
        {tabs.map((tab) => {
          const active = tab.path === activePath;
          return (
            <div key={tab.path} className={'editor-tab' + (active ? ' active' : '')}>
              <button
                type="button"
                role="tab"
                aria-selected={active}
                className="editor-tab-main"
                title={tab.path}
                onClick={() => onSelect(tab.path)}
              >
                <span className="editor-tab-name">{tab.name}</span>
              </button>
              <button
                type="button"
                className="editor-tab-close"
                aria-label={`Close ${tab.name}`}
                title="Close"
                onClick={(event) => {
                  event.stopPropagation();
                  onClose(tab.path);
                }}
              >
                <X size={11} aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
