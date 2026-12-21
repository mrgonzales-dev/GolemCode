import { useRef, useState } from 'react';
import { FolderPlus, SquarePen } from 'lucide-react';
import { MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH } from '../../lib/sidebarPreferences.js';
import { draftPreviewText } from '../../lib/projectSidebar.js';
import { ConfirmDialog } from '../ConfirmDialog.jsx';
import { ProjectFolderRow } from './ProjectFolderRow.jsx';
import { ProjectScopeMenu } from './ProjectScopeMenu.jsx';
import { SidebarChatRow } from './SidebarChatRow.jsx';
import { SidebarDraftRow } from './SidebarDraftRow.jsx';

export function ProjectSidebar({
  sidebarProjects,
  allProjects,
  currentProjectId,
  scopeProjectIds,
  busy,
  width,
  isNarrow,
  overlayOpen,
  draftPreviews,
  onSetWidth,
  onResetWidth,
  onCloseOverlay,
  onToggleProject,
  onNewChat,
  onOpenChat,
  onAddProject,
  onRenameProject,
  onDeleteProject,
  onRenameChat,
  onRemoveChat,
  onSetScope,
  onToggleScope,
}) {
  const [deleteTarget, setDeleteTarget] = useState(null);
  const resizeState = useRef(null);

  const closeOverlayIfNarrow = () => {
    if (isNarrow) onCloseOverlay();
  };

  const handleAddProject = () => {
    if (busy) return;
    closeOverlayIfNarrow();
    onAddProject();
  };

  const handleNewChat = (projectId) => {
    if (busy || !projectId) return;
    closeOverlayIfNarrow();
    onNewChat(projectId);
  };

  const handleOpenChat = (chatId, projectId) => {
    if (busy) return;
    closeOverlayIfNarrow();
    onOpenChat(chatId, projectId);
  };

  const handleResizePointerDown = (event) => {
    if (isNarrow) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    resizeState.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width };
  };

  const handleResizePointerMove = (event) => {
    const state = resizeState.current;
    if (!state || state.pointerId !== event.pointerId) return;
    onSetWidth(state.startWidth + (event.clientX - state.startX));
  };

  const handleResizePointerUp = (event) => {
    if (resizeState.current?.pointerId !== event.pointerId) return;
    resizeState.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    await onDeleteProject(deleteTarget.id, deleteTarget.chatCount);
    setDeleteTarget(null);
  };

  return (
    <>
      {isNarrow && overlayOpen && (
        <button
          type="button"
          className="sidebar-scrim"
          aria-label="Close sidebar"
          tabIndex={-1}
          onClick={onCloseOverlay}
        />
      )}
      <aside
        className={'sidebar' + (isNarrow ? ' sidebar-overlay' : '')}
        style={isNarrow ? undefined : { width }}
        aria-label="Projects"
      >
        <div className="sidebar-header">
          <ProjectScopeMenu
            projects={allProjects}
            scopeProjectIds={scopeProjectIds}
            addDisabled={busy}
            onSetScope={onSetScope}
            onToggleScope={onToggleScope}
            onAddProject={handleAddProject}
          />
          <button
            type="button"
            className="sidebar-icon-button sidebar-new-chat"
            aria-label="New chat in current project"
            title={busy ? 'Stop the running turn before changing chats' : 'New chat in current project'}
            disabled={busy}
            onClick={() => handleNewChat(currentProjectId)}
          >
            <SquarePen size={15} aria-hidden="true" />
          </button>
        </div>
        <div className="sidebar-scroll">
          {sidebarProjects.length === 0 ? (
            <div className="sidebar-empty">
              {allProjects.length > 0 ? (
                <>
                  <span>No projects in this view</span>
                  <button type="button" className="sidebar-empty-action" onClick={() => onSetScope([])}>
                    Show all projects
                  </button>
                </>
              ) : (
                <span>No projects yet</span>
              )}
            </div>
          ) : (
            sidebarProjects.map(({ project, expanded, chats, draft }) => (
              <div key={project.id} className={'project-group' + (expanded ? ' expanded' : '')}>
                <ProjectFolderRow
                  project={project}
                  expanded={expanded}
                  active={project.id === currentProjectId}
                  chatCount={chats.length + (draft ? 1 : 0)}
                  busy={busy}
                  onToggle={() => onToggleProject(project.id)}
                  onNewChat={() => handleNewChat(project.id)}
                  onRename={(title) => onRenameProject(project.id, title)}
                  onDelete={() => setDeleteTarget({ id: project.id, title: project.title, chatCount: chats.length })}
                />
                {expanded && (
                  <div className="project-children" role="group" aria-label={'Chats in ' + project.title}>
                    {draft && (
                      <SidebarDraftRow
                        draft={draft}
                        preview={draftPreviewText(draft, draftPreviews)}
                        isCurrent={draft.id === draftPreviews.currentId}
                        busy={busy}
                        onOpen={(id) => handleOpenChat(id, project.id)}
                      />
                    )}
                    {chats.map((chat) => (
                      <SidebarChatRow
                        key={chat.id}
                        chat={chat}
                        isCurrent={chat.isCurrent}
                        busy={busy}
                        onOpen={(id) => handleOpenChat(id, project.id)}
                        onRename={onRenameChat}
                        onRemove={onRemoveChat}
                      />
                    ))}
                    {!draft && chats.length === 0 && <div className="project-empty">No chats yet</div>}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
        <div className="sidebar-footer">
          <button
            type="button"
            className="add-project-button"
            disabled={busy}
            title={busy ? 'Stop the running turn before adding a project' : undefined}
            onClick={handleAddProject}
          >
            <FolderPlus size={14} aria-hidden="true" />
            <span>Add project</span>
          </button>
        </div>
        {!isNarrow && (
          <div
            className="sidebar-resize-handle"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize sidebar"
            aria-valuemin={MIN_SIDEBAR_WIDTH}
            aria-valuemax={MAX_SIDEBAR_WIDTH}
            aria-valuenow={Math.round(width)}
            tabIndex={0}
            onPointerDown={handleResizePointerDown}
            onPointerMove={handleResizePointerMove}
            onPointerUp={handleResizePointerUp}
            onPointerCancel={handleResizePointerUp}
            onDoubleClick={onResetWidth}
            onKeyDown={(event) => {
              if (event.key === 'ArrowLeft') {
                event.preventDefault();
                onSetWidth(width - 16);
              }
              if (event.key === 'ArrowRight') {
                event.preventDefault();
                onSetWidth(width + 16);
              }
            }}
          />
        )}
      </aside>
      {deleteTarget && (
        <ConfirmDialog
          title="Delete project?"
          busy={busy}
          message={
            deleteTarget.chatCount > 0
              ? `This removes the project and ${deleteTarget.chatCount === 1 ? '1 chat' : deleteTarget.chatCount + ' chats'} from GolemCode. The folder on disk is not changed.`
              : 'This removes the project from GolemCode. The folder on disk is not changed.'
          }
          confirmLabel="Delete project"
          onCancel={() => setDeleteTarget(null)}
          onConfirm={confirmDelete}
        />
      )}
    </>
  );
}
