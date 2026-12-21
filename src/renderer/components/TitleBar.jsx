import { LayoutGrid, Minus, PanelLeft, PanelRight, Square, X } from 'lucide-react';
import { IconButton } from './IconButton.jsx';

export function TitleBar({
  sidebarVisible,
  onToggleSidebar,
  onOpenSettings,
  settingsButtonRef,
  rightPanelOpen,
  onToggleRightPanel,
  workspaceMode = false,
  onToggleWorkspace,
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
      <div className="titlebar-start">
        <IconButton
          label="Toggle sidebar"
          className="sidebar-toggle"
          aria-pressed={sidebarVisible}
          onClick={onToggleSidebar}
        >
          <PanelLeft size={15} />
        </IconButton>
        <button
          ref={settingsButtonRef}
          type="button"
          className="wordmark"
          aria-label="GOLEM CODE — open settings"
          onClick={onOpenSettings}
        >
          GOLEM CODE
        </button>
      </div>
      <div className="titlebar-end">
        <IconButton
          label="Toggle workspace overview (Ctrl/Cmd+Shift+G)"
          className="workspace-toggle"
          aria-pressed={workspaceMode}
          onClick={onToggleWorkspace}
        >
          <LayoutGrid size={15} aria-hidden="true" />
        </IconButton>
        <IconButton
          label="Toggle right panel"
          className="right-panel-toggle"
          aria-pressed={rightPanelOpen}
          data-right-panel-toggle="true"
          disabled={workspaceMode}
          onClick={onToggleRightPanel}
        >
          <PanelRight size={15} aria-hidden="true" />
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
