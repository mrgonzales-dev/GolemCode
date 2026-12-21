import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Folder, FolderPlus, ListFilter } from 'lucide-react';
import { projectMonogram } from '../../lib/projectSidebar.js';

export function ProjectScopeMenu({
  projects,
  scopeProjectIds,
  addDisabled = false,
  onSetScope,
  onToggleScope,
  onAddProject,
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);
  const triggerRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => {
      if (!wrapRef.current?.contains(event.target)) setOpen(false);
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const sortedProjects = useMemo(
    () =>
      [...(projects ?? [])].sort(
        (left, right) =>
          String(left.title ?? '').localeCompare(String(right.title ?? '')) ||
          String(left.id).localeCompare(String(right.id)),
      ),
    [projects],
  );
  const scopeSet = new Set(scopeProjectIds ?? []);
  const selected = sortedProjects.filter((project) => scopeSet.has(project.id));
  const label =
    selected.length === 0
      ? 'All projects'
      : selected.length === 1
        ? selected[0].title
        : `Projects: ${selected.map((project) => project.title).join(', ')}`;

  return (
    <div className="project-scope-wrap" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className="sidebar-scope-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={'Project scope: ' + label}
        title={label}
        onClick={() => setOpen((value) => !value)}
      >
        <ListFilter size={14} aria-hidden="true" />
        <span className="sidebar-scope-label">{label}</span>
      </button>
      {open && (
        <div className="project-scope-popover" role="menu" aria-label="Projects">
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={scopeSet.size === 0}
            className="scope-item"
            onClick={() => {
              onSetScope([]);
              setOpen(false);
            }}
          >
            <Folder size={14} aria-hidden="true" />
            <span className="scope-item-label">All projects</span>
            {scopeSet.size === 0 && <Check size={14} className="scope-check" aria-hidden="true" />}
          </button>
          {sortedProjects.map((project) => {
            const checked = scopeSet.has(project.id);
            return (
              <button
                key={project.id}
                type="button"
                role="menuitemcheckbox"
                aria-checked={checked}
                className="scope-item"
                onClick={(event) => {
                  if (event.shiftKey) {
                    onToggleScope(project.id);
                  } else {
                    onSetScope([project.id]);
                    setOpen(false);
                  }
                }}
              >
                <span className="project-monogram scope-monogram" aria-hidden="true">
                  {projectMonogram(project.title)}
                </span>
                <span className="scope-item-label">{project.title}</span>
                {checked && <Check size={14} className="scope-check" aria-hidden="true" />}
              </button>
            );
          })}
          <button
            type="button"
            role="menuitem"
            className="scope-item scope-add"
            disabled={addDisabled}
            onClick={() => {
              setOpen(false);
              onAddProject();
            }}
          >
            <FolderPlus size={14} aria-hidden="true" />
            <span className="scope-item-label">Add project</span>
          </button>
        </div>
      )}
    </div>
  );
}
