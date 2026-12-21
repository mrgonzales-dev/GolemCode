import { useRef, useState } from 'react';
import { FolderPlus, Settings, SquarePen } from 'lucide-react';
import { MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH } from '../../lib/sidebarPreferences.js';
import { draftPreviewText } from '../../lib/projectSidebar.js';
import { CHAT_DRAG_TYPE, PROJECT_DRAG_TYPE, dropPlacement, moveOrder } from '../../lib/sidebarOrder.js';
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
  onDeleteProject,
  onRenameChat,
  onRemoveChat,
  onSetScope,
  onToggleScope,
  allProjectIds = [],
  onReorderProjects,
  onReorderChats,
  onOpenSettings,
  settingsButtonRef,
}) {
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [drag, setDrag] = useState(null);
  const [drop, setDrop] = useState(null);
  const dragRef = useRef(null);
  const resizeState = useRef(null);

  const resetDrag = () => {
    dragRef.current = null;
    setDrag(null);
    setDrop(null);
  };

  const updateDrop = (next) => {
    setDrop((current) => {
      if (!current && !next) return current;
      if (
        current &&
        next &&
        current.kind === next.kind &&
        current.id === next.id &&
        current.projectId === next.projectId &&
        current.placement === next.placement
      ) {
        return current;
      }
      return next;
    });
  };

  const hasDragType = (event, type) => {
    const types = event.dataTransfer?.types;
    return types ? Array.from(types).includes(type) : false;
  };

  const beginProjectDrag = (event, projectId) => {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(PROJECT_DRAG_TYPE, projectId);
    dragRef.current = { kind: 'project', id: projectId };
    setDrag(dragRef.current);
    setDrop(null);
  };

  const projectDragOver = (event, projectId) => {
    const current = dragRef.current;
    if (!current || current.kind !== 'project' || current.id === projectId) return;
    if (!hasDragType(event, PROJECT_DRAG_TYPE)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const rect = event.currentTarget.getBoundingClientRect();
    updateDrop({
      kind: 'project',
      id: projectId,
      placement: dropPlacement(event.clientY, rect.top, rect.height),
    });
  };

  const projectDragLeave = (event, projectId) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    setDrop((current) => (current && current.kind === 'project' && current.id === projectId ? null : current));
  };

  const projectDrop = (event, projectId) => {
    const current = dragRef.current;
    if (!current || current.kind !== 'project' || current.id === projectId) {
      resetDrag();
      return;
    }
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const placement = dropPlacement(event.clientY, rect.top, rect.height);
    const next = moveOrder(allProjectIds, current.id, projectId, placement);
    if (next) onReorderProjects?.(next);
    resetDrag();
  };

  const beginChatDrag = (event, projectId, chatId) => {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(CHAT_DRAG_TYPE, chatId);
    dragRef.current = { kind: 'chat', id: chatId, projectId };
    setDrag(dragRef.current);
    setDrop(null);
  };

  const chatDragOver = (event, projectId, chatId) => {
    const current = dragRef.current;
    if (!current || current.kind !== 'chat' || current.projectId !== projectId || current.id === chatId) {
      return;
    }
    if (!hasDragType(event, CHAT_DRAG_TYPE)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const rect = event.currentTarget.getBoundingClientRect();
    updateDrop({
      kind: 'chat',
      id: chatId,
      projectId,
      placement: dropPlacement(event.clientY, rect.top, rect.height),
    });
  };

  const chatDragLeave = (event, projectId, chatId) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    setDrop((current) =>
      current && current.kind === 'chat' && current.projectId === projectId && current.id === chatId ? null : current,
    );
  };

  const chatDrop = (event, projectId, chatId) => {
    const current = dragRef.current;
    if (!current || current.kind !== 'chat' || current.projectId !== projectId || current.id === chatId) {
      resetDrag();
      return;
    }
    const group = sidebarProjects.find((entry) => entry.project.id === projectId);
    if (!group) {
      resetDrag();
      return;
    }
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const placement = dropPlacement(event.clientY, rect.top, rect.height);
    const next = moveOrder(
      group.chats.map((chat) => chat.id),
      current.id,
      chatId,
      placement,
    );
    if (next) onReorderChats?.(projectId, next);
    resetDrag();
  };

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

  const handleOpenSettings = () => {
    closeOverlayIfNarrow();
    onOpenSettings?.();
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
            className="sidebar-icon-button sidebar-add-project"
            aria-label="Add project"
            title={busy ? 'Stop the running turn before adding a project' : 'Add project'}
            disabled={busy}
            onClick={handleAddProject}
          >
            <FolderPlus size={15} aria-hidden="true" />
          </button>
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
            sidebarProjects.map(({ project, expanded, chats, draft }) => {
              const projectDragging = drag?.kind === 'project' && drag.id === project.id;
              const projectDropPlacement = drop?.kind === 'project' && drop.id === project.id ? drop.placement : null;
              return (
                <div key={project.id} className={'project-group' + (expanded ? ' expanded' : '')}>
                  <ProjectFolderRow
                    project={project}
                    expanded={expanded}
                    active={project.id === currentProjectId}
                    chatCount={chats.length + (draft ? 1 : 0)}
                    busy={busy}
                    dragging={projectDragging}
                    dropPlacement={projectDropPlacement}
                    onToggle={() => onToggleProject(project.id)}
                    onNewChat={() => handleNewChat(project.id)}
                    onDelete={() => setDeleteTarget({ id: project.id, title: project.title, chatCount: chats.length })}
                    onDragStart={(event) => beginProjectDrag(event, project.id)}
                    onDragEnd={resetDrag}
                    onDragOver={(event) => projectDragOver(event, project.id)}
                    onDragLeave={(event) => projectDragLeave(event, project.id)}
                    onDrop={(event) => projectDrop(event, project.id)}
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
                      {chats.map((chat) => {
                        const chatDragging =
                          drag?.kind === 'chat' && drag.projectId === project.id && drag.id === chat.id;
                        const chatDropPlacement =
                          drop?.kind === 'chat' && drop.projectId === project.id && drop.id === chat.id
                            ? drop.placement
                            : null;
                        return (
                          <SidebarChatRow
                            key={chat.id}
                            chat={chat}
                            isCurrent={chat.isCurrent}
                            busy={busy}
                            dragging={chatDragging}
                            dropPlacement={chatDropPlacement}
                            onOpen={(id) => handleOpenChat(id, project.id)}
                            onRename={onRenameChat}
                            onRemove={onRemoveChat}
                            onDragStart={(event) => beginChatDrag(event, project.id, chat.id)}
                            onDragEnd={resetDrag}
                            onDragOver={(event) => chatDragOver(event, project.id, chat.id)}
                            onDragLeave={(event) => chatDragLeave(event, project.id, chat.id)}
                            onDrop={(event) => chatDrop(event, project.id, chat.id)}
                          />
                        );
                      })}
                      {!draft && chats.length === 0 && <div className="project-empty">No chats yet</div>}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
        <div className="sidebar-footer">
          <button ref={settingsButtonRef} type="button" className="sidebar-settings" onClick={handleOpenSettings}>
            <Settings size={15} aria-hidden="true" />
            <span>Settings</span>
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
