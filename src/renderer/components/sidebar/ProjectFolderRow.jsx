import { useEffect, useRef, useState } from 'react';
import { ChevronDown, MoreHorizontal, Plus } from 'lucide-react';
import { projectMonogram } from '../../lib/projectSidebar.js';

export function ProjectFolderRow({ project, expanded, chatCount, busy, onToggle, onNewChat, onRename, onDelete }) {
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(project.title);
  const [menuOpen, setMenuOpen] = useState(false);
  const headerRef = useRef(null);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onPointerDown = (event) => {
      if (!headerRef.current?.contains(event.target)) setMenuOpen(false);
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const commitRename = () => {
    setEditing(false);
    const title = draftTitle.trim();
    if (title && title !== project.title) onRename(title);
  };

  return (
    <div className={'project-group' + (expanded ? ' expanded' : '')}>
      <div className="project-header" ref={headerRef}>
        {editing ? (
          <div className="project-edit-row">
            <span className="project-monogram" aria-hidden="true">
              {projectMonogram(project.title)}
            </span>
            <input
              autoFocus
              className="sidebar-edit-input"
              aria-label="Project name"
              value={draftTitle}
              onChange={(event) => setDraftTitle(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') commitRename();
                if (event.key === 'Escape') {
                  setDraftTitle(project.title);
                  setEditing(false);
                }
              }}
              onBlur={commitRename}
            />
          </div>
        ) : (
          <button
            type="button"
            className="project-toggle"
            aria-expanded={expanded}
            title={project.title}
            onClick={onToggle}
          >
            <ChevronDown size={13} className={'project-chevron' + (expanded ? '' : ' collapsed')} aria-hidden="true" />
            <span className="project-monogram" aria-hidden="true">
              {projectMonogram(project.title)}
            </span>
            <span className="project-name">{project.title}</span>
            {!expanded && chatCount > 0 && <span className="project-count">{chatCount}</span>}
          </button>
        )}
        {!editing && (
          <span className="project-actions">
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
              aria-label={'Project actions for ' + project.title}
              title="Project actions"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((value) => !value)}
            >
              <MoreHorizontal size={14} aria-hidden="true" />
            </button>
          </span>
        )}
        {menuOpen && (
          <div className="project-menu" role="menu" aria-label={'Actions for ' + project.title}>
            <button
              type="button"
              role="menuitem"
              className="project-menu-item"
              onClick={() => {
                setMenuOpen(false);
                setDraftTitle(project.title);
                setEditing(true);
              }}
            >
              Rename
            </button>
            <button
              type="button"
              role="menuitem"
              className="project-menu-item"
              disabled={busy}
              title={busy ? 'Stop the running turn before deleting a project' : undefined}
              onClick={() => {
                setMenuOpen(false);
                onDelete();
              }}
            >
              Delete project
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
