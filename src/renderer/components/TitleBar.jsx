import { Minus, PanelLeft, Square, X } from 'lucide-react';
import { IconButton } from './IconButton.jsx';

export function TitleBar({
  sidebarVisible,
  onToggleSidebar,
  menuOpen,
  menuRef,
  onToggleMenu,
  backgroundCompaction,
  followUpBehavior,
  onToggleBackgroundCompaction,
  onToggleFollowUps,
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
        <div className="menu-wrap" ref={menuRef}>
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
            <div className="app-popover" aria-label="App settings">
              {backgroundCompaction?.supported && (
                <button
                  className="app-menu-item"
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
                className="app-menu-item"
                type="button"
                onClick={onToggleFollowUps}
                title="Messages sent while a turn is running: steer the current turn or queue behind it"
              >
                <span>Follow-ups</span>
                <small>{followUpBehavior === 'queue' ? 'Queue' : 'Steer'}</small>
              </button>
            </div>
          )}
        </div>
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
