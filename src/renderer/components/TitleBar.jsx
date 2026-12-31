import { Workflow, FileCode2, Globe, LayoutGrid, Minus, PanelLeft, Square, SquareMenu, X } from 'lucide-react';
import { browserToggleState } from '../lib/browserPanel.js';
import { threadDetailsToggleState } from '../lib/rightPanel.js';
import { GolemLogo } from './icons/GolemLogo.jsx';
import { IconButton } from './IconButton.jsx';

export function TitleBar({
  sidebarVisible,
  onToggleSidebar,
  rightPanelOpen,
  onToggleRightPanel,
  browserOpen = false,
  onToggleBrowser,
  editorOpen = false,
  onToggleEditor,
  workspaceMode = false,
  onToggleWorkspace,
  managerActive,
  onManager,
  onMinimize,
  onMaximize,
  onClose,
}) {
  const threadDetailsToggle = threadDetailsToggleState({ rightPanelOpen, workspaceMode, editorOpen });
  const browserToggle = browserToggleState({ browserOpen, editorOpen });

  return (
    <header
      className="titlebar"
      onDoubleClick={(event) => {
        if (!event.target.closest('button')) onMaximize();
      }}
    >
      <div className="titlebar-start">
        <IconButton
          label="Toggle sidebar"
          className="sidebar-toggle"
          aria-pressed={sidebarVisible}
          onClick={onToggleSidebar}
        >
          <PanelLeft size={15} />
        </IconButton>
        <span className="wordmark">
          <GolemLogo size={20} />
          GOLEM CODE
        </span>
      </div>
      <div className="titlebar-end">
        <IconButton
          label="Toggle code viewer"
          aria-label="Toggle code viewer"
          className="editor-toggle"
          aria-pressed={editorOpen}
          data-editor-toggle="true"
          onClick={onToggleEditor}
        >
          <FileCode2 size={15} aria-hidden="true" />
        </IconButton>
        <IconButton
          label="Toggle workspace panes (Ctrl/Cmd+Shift+G)"
          className="workspace-toggle"
          aria-pressed={workspaceMode}
          onClick={onToggleWorkspace}
        >
          <LayoutGrid size={15} aria-hidden="true" />
        </IconButton>
        <IconButton
          label="Workflow Manager"
          aria-label="Workflow Manager"
          className="workspace-toggle"
          aria-pressed={managerActive}
          onClick={onManager}
        >
          <Workflow size={15} />
        </IconButton>
        <IconButton
          label="Toggle browser panel"
          aria-label="Toggle browser panel"
          className="browser-toggle"
          aria-pressed={browserToggle.pressed}
          data-browser-toggle="true"
          disabled={browserToggle.disabled}
          onClick={onToggleBrowser}
        >
          <Globe size={15} aria-hidden="true" />
        </IconButton>
        <IconButton
          label="Toggle thread details"
          aria-label="Toggle thread details panel"
          className="right-panel-toggle"
          aria-pressed={threadDetailsToggle.pressed}
          data-right-panel-toggle="true"
          disabled={threadDetailsToggle.disabled}
          onClick={onToggleRightPanel}
        >
          <SquareMenu size={15} aria-hidden="true" />
        </IconButton>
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
      </div>
    </header>
  );
}
