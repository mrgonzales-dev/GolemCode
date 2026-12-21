import { ChevronDown, LayoutGrid, Plus, Trash2 } from 'lucide-react';

export function ProjectFolderRow({
  project,
  expanded,
  active,
  chatCount,
  busy,
  onToggle,
  onNewChat,
  onDelete,
  workspaceActive = false,
  onWorkspace,
  dragging = false,
  dropPlacement = null,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop,
}) {
  return (
    <div
      className={
        'project-header' +
        (active ? ' active' : '') +
        (dragging ? ' dragging' : '') +
        (dropPlacement ? ' drop-' + dropPlacement : '')
      }
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <button
        type="button"
        className="project-toggle"
        aria-expanded={expanded}
        title={project.title}
        draggable
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onClick={onToggle}
      >
        <ChevronDown size={13} className={'project-chevron' + (expanded ? '' : ' collapsed')} aria-hidden="true" />
        <span className="project-name">{project.title}</span>
        {!expanded && chatCount > 0 && <span className="project-count">{chatCount}</span>}
      </button>
      <span className="project-actions">
        <button
          type="button"
          className="sidebar-icon-button workspace-project-toggle"
          aria-label={'Toggle workspace overview for ' + project.title}
          aria-pressed={workspaceActive}
          title={workspaceActive ? 'Leave workspace overview' : 'Workspace overview'}
          onClick={onWorkspace}
        >
          <LayoutGrid size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="sidebar-icon-button"
          aria-label={'New chat in ' + project.title}
          title={busy ? 'Stop the running turn before changing chats' : 'New chat in ' + project.title}
          disabled={busy}
          onClick={onNewChat}
        >
          <Plus size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="sidebar-icon-button"
          aria-label={'Delete project ' + project.title}
          title={busy ? 'Stop the running turn before deleting a project' : 'Delete project'}
          disabled={busy}
          onClick={onDelete}
        >
          <Trash2 size={13} aria-hidden="true" />
        </button>
      </span>
    </div>
  );
}
