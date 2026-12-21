import { useEffect, useMemo, useRef, useState } from 'react';
import { ChartNoAxesColumn, FolderPlus, Settings, SquarePen } from 'lucide-react';
import { MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH } from '../../lib/sidebarPreferences.js';
import { draftPreviewText } from '../../lib/projectSidebar.js';
import { CHAT_DRAG_TYPE, PROJECT_DRAG_TYPE, dropPlacement, moveOrder } from '../../lib/sidebarOrder.js';
import { SEARCH_DEBOUNCE_MS, moveSearchHighlight, resolveSearchResults } from '../../lib/sidebarSearch.js';
import { ConfirmDialog } from '../ConfirmDialog.jsx';
import { ProjectFolderRow } from './ProjectFolderRow.jsx';
import { ProjectScopeMenu } from './ProjectScopeMenu.jsx';
import { SidebarChatRow } from './SidebarChatRow.jsx';
import { SidebarDraftRow } from './SidebarDraftRow.jsx';
import { SidebarSearchField } from './SidebarSearchField.jsx';
import { SidebarSearchPanel } from './SidebarSearchPanel.jsx';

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
  onUpdateThreadSummary,
  onRemoveChat,
  onSetScope,
  onToggleScope,
  allProjectIds = [],
  onReorderProjects,
  onReorderChats,
  onOpenSettings,
  settingsButtonRef,
  onOpenUsage,
  usageButtonRef,
  workspaceMode = false,
  onToggleWorkspace,
  onSearchChats,
  searchHistory = [],
  onRememberSearch,
  onClearSearchHistory,
}) {
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [drag, setDrag] = useState(null);
  const [drop, setDrop] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [highlightKey, setHighlightKey] = useState(null);
  const [keyboardHighlight, setKeyboardHighlight] = useState(false);
  const [searchState, setSearchState] = useState({ query: '', scopeKey: '', status: 'idle', results: [] });
  const dragRef = useRef(null);
  const resizeState = useRef(null);
  const searchInputRef = useRef(null);
  const clearHistoryRef = useRef(null);

  const trimmedQuery = searchQuery.trim();
  const isSearching = trimmedQuery.length > 0;
  const scopeKey = JSON.stringify(scopeProjectIds ?? []);

  useEffect(() => {
    if (!trimmedQuery) return undefined;
    let cancelled = false;
    const timer = setTimeout(() => {
      if (typeof onSearchChats !== 'function') {
        if (!cancelled) setSearchState({ query: trimmedQuery, scopeKey, status: 'error', results: [] });
        return;
      }
      Promise.resolve()
        .then(() => onSearchChats(trimmedQuery, JSON.parse(scopeKey)))
        .then((results) => {
          if (!cancelled) {
            setSearchState({
              query: trimmedQuery,
              scopeKey,
              status: 'ready',
              results: Array.isArray(results) ? results : [],
            });
          }
        })
        .catch(() => {
          if (!cancelled) setSearchState({ query: trimmedQuery, scopeKey, status: 'error', results: [] });
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [trimmedQuery, scopeKey, onSearchChats]);

  const matchedState = searchState.query === trimmedQuery && searchState.scopeKey === scopeKey;
  const rows = useMemo(
    () => resolveSearchResults(matchedState ? searchState.results : [], sidebarProjects),
    [matchedState, searchState, sidebarProjects],
  );
  const showRecentSearches = searchFocused && !isSearching && searchHistory.length > 0;
  const listKeys = showRecentSearches
    ? searchHistory.map((query) => 'recent:' + query)
    : isSearching
      ? rows.map((row) => 'chat:' + row.chat.id)
      : [];
  const highlightIndex = highlightKey === null ? -1 : listKeys.indexOf(highlightKey);
  const activeIndex = showRecentSearches
    ? highlightIndex
    : isSearching && rows.length > 0
      ? Math.max(0, highlightIndex)
      : -1;
  const activeKey = activeIndex >= 0 && activeIndex < listKeys.length ? listKeys[activeIndex] : null;
  const activeResultId = activeIndex >= 0 ? 'sidebar-search-result-' + activeIndex : undefined;
  const resultsVisible = showRecentSearches || (isSearching && rows.length > 0);
  const searchStatus = matchedState ? searchState.status : isSearching ? 'loading' : 'idle';

  useEffect(() => {
    if (!keyboardHighlight || activeIndex < 0) return;
    document.getElementById('sidebar-search-result-' + activeIndex)?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, keyboardHighlight]);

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

  const handleOpenUsage = () => {
    closeOverlayIfNarrow();
    onOpenUsage?.();
  };

  const changeSearch = (value) => {
    setSearchQuery(value);
    setSearchState({ query: '', scopeKey: '', status: 'idle', results: [] });
    setHighlightKey(null);
    setKeyboardHighlight(false);
  };

  const rememberAndClearSearch = () => {
    if (trimmedQuery) onRememberSearch?.(trimmedQuery);
    changeSearch('');
    setSearchFocused(true);
    searchInputRef.current?.focus();
  };

  const selectRecent = (query) => {
    changeSearch(query);
    setSearchFocused(true);
    searchInputRef.current?.focus();
  };

  const highlightSearchKey = (key) => {
    setHighlightKey(key);
    setKeyboardHighlight(false);
  };

  const openSearchResult = (row) => {
    if (busy) return;
    if (trimmedQuery) onRememberSearch?.(trimmedQuery);
    handleOpenChat(row.chat.id, row.project.id);
  };

  const handleSearchKeyDown = (event) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      if (isSearching) {
        event.preventDefault();
        event.stopPropagation();
        rememberAndClearSearch();
      } else if (showRecentSearches) {
        event.preventDefault();
        event.stopPropagation();
        setSearchFocused(false);
        setHighlightKey(null);
        setKeyboardHighlight(false);
        searchInputRef.current?.blur();
      }
      return;
    }
    const items = showRecentSearches ? searchHistory : isSearching ? rows : [];
    if (items.length === 0) {
      if (event.key === 'Enter' && isSearching) onRememberSearch?.(trimmedQuery);
      return;
    }
    const keyAt = (index) => (showRecentSearches ? 'recent:' + items[index] : 'chat:' + items[index].chat.id);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const nextIndex = moveSearchHighlight(activeIndex, step, items.length);
      setHighlightKey(keyAt(nextIndex));
      setKeyboardHighlight(true);
      return;
    }
    if (event.key === 'Enter' && activeIndex >= 0) {
      event.preventDefault();
      if (showRecentSearches) selectRecent(items[activeIndex]);
      else if (isSearching) openSearchResult(items[activeIndex]);
    }
  };

  const handleSidebarBlur = (event) => {
    if (!searchFocused) return;
    const next = event.relatedTarget;
    if (next instanceof Node && (searchInputRef.current?.contains(next) || clearHistoryRef.current?.contains(next))) {
      return;
    }
    setSearchFocused(false);
    setHighlightKey(null);
    setKeyboardHighlight(false);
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
        onBlurCapture={handleSidebarBlur}
      >
        <div className="sidebar-header">
          <div className="sidebar-search">
            <SidebarSearchField
              inputRef={searchInputRef}
              query={searchQuery}
              activeResultId={activeResultId}
              resultsVisible={resultsVisible}
              onChange={changeSearch}
              onFocus={() => setSearchFocused(true)}
              onKeyDown={handleSearchKeyDown}
              onClear={rememberAndClearSearch}
            />
          </div>
          <div className="sidebar-header-row">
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
        </div>
        <div className="sidebar-scroll">
          {showRecentSearches ? (
            <SidebarSearchPanel
              mode="recents"
              recents={searchHistory}
              activeKey={activeKey}
              keyboardHighlight={keyboardHighlight}
              clearHistoryRef={clearHistoryRef}
              onHighlight={highlightSearchKey}
              onSelectRecent={selectRecent}
              onClearHistory={() => {
                onClearSearchHistory?.();
                setSearchFocused(true);
                searchInputRef.current?.focus();
              }}
            />
          ) : isSearching ? (
            <SidebarSearchPanel
              mode="results"
              status={searchStatus}
              rows={rows}
              activeKey={activeKey}
              keyboardHighlight={keyboardHighlight}
              busy={busy}
              onHighlight={highlightSearchKey}
              onOpenResult={openSearchResult}
            />
          ) : sidebarProjects.length === 0 ? (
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
                    workspaceActive={workspaceMode && project.id === currentProjectId}
                    onWorkspace={() => onToggleWorkspace?.(project.id)}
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
                            onUpdateThreadSummary={onUpdateThreadSummary}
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
          <button ref={usageButtonRef} type="button" className="sidebar-settings" onClick={handleOpenUsage}>
            <ChartNoAxesColumn size={15} aria-hidden="true" />
            <span>Usage</span>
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
