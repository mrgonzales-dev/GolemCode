import { WorkflowContext, useProjectWorkflows } from './hooks/useWorkflowManager.js';
import { WorkflowManager } from './components/WorkflowManager.jsx';
import { ProviderSettings } from './components/settings/ProviderSettings.jsx';
import { defaultBrowserState } from '../shared/browser.js';
import { findPane, firstPaneId } from '../shared/workspaceLayout.js';
import { BrowserPanel } from './components/BrowserPanel.jsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AgentBar } from './components/AgentBar.jsx';
import { EditorPane } from './components/editor/EditorPane.jsx';
import { ProjectFinder } from './components/ProjectFinder.jsx';
import { ProjectSidebar } from './components/sidebar/ProjectSidebar.jsx';
import { AboutSettings } from './components/settings/AboutSettings.jsx';
import { GeneralSettings } from './components/settings/GeneralSettings.jsx';
import { SettingsDialog } from './components/settings/SettingsDialog.jsx';
import { UsageDialog } from './components/UsageDialog.jsx';
import { ConfirmDialog } from './components/ConfirmDialog.jsx';
import { VoiceSettings } from './components/settings/VoiceSettings.jsx';
import { RightPanel } from './components/RightPanel.jsx';
import { ThreadPane } from './components/ThreadPane.jsx';
import { TitleBar } from './components/TitleBar.jsx';
import { WorkspacePanes } from './components/WorkspacePanes.jsx';
import { useEditorOpenState } from './hooks/useEditorOpenState.js';
import { useGridState } from './hooks/useGridState.js';
import { useRightPanelState } from './hooks/useRightPanelState.js';
import { useSidebarState } from './hooks/useSidebarState.js';
import { useVoiceInput } from './hooks/useVoiceInput.js';
import { browserPanelVisible } from './lib/browserPanel.js';
import { hasUnsavedWorkflowEdits } from './lib/workflowClose.js';
import { formatDirectory } from './lib/format.js';
import { buildProjectSidebar } from './lib/projectSidebar.js';
import { focusedPaneIdOf, isDraftId } from './lib/workspacePanes.js';

const api = window.golem;
const modLabel = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
const noop = () => {};

function focusedPaneVoiceKey(layout, focusedPaneId) {
  if (!layout || !layout.layout) return null;
  const paneId = focusedPaneId || firstPaneId(layout.layout);
  const pane = paneId ? findPane(layout.layout, paneId) : null;
  return pane ? (pane.threadId ?? pane.id) : null;
}

export function App() {
  const [state, setState] = useState({
    history: [],
    drafts: [],
    projects: [],
    models: [],
    connection: 'connecting',
    agents: [],
    activeAgent: null,
    selectedAgentId: null,
    agentPoke: { enabled: true, autoStart: true },
  });
  const sidebar = useSidebarState();
  const { rightPanelOpen, setRightPanelOpen } = useRightPanelState(state.current?.id ?? null);
  const grid = useGridState();
  const { editorOpen, setEditorOpen } = useEditorOpenState();
  const browserState = state.workspace?.browser ?? defaultBrowserState();
  const browserOpen = Boolean(browserState.open);
  const browserVisible = browserPanelVisible({ browserOpen, editorOpen });
  const threadDetailsVisible = Boolean(rightPanelOpen && !browserOpen);
  const sidebarRevealProject = sidebar.revealProject;
  const [localError, setLocalError] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState('general');
  const [usageOpen, setUsageOpen] = useState(false);
  const [projectFinderOpen, setProjectFinderOpen] = useState(false);
  const [editorRequest, setEditorRequest] = useState(null);
  const [handoffAgentId, setHandoffAgentId] = useState(null);
  const [focusedDraft, setFocusedDraft] = useState({ text: '', attachments: [] });
  const [spawnResetKey, setSpawnResetKey] = useState(0);
  const [questionDrafts] = useState(() => ({}));
  const [drafts] = useState(() => new Map());
  const [voiceActiveKey, setVoiceActiveKey] = useState(null);
  const settingsButton = useRef(null);
  const usageButton = useRef(null);
  const voiceTargetRef = useRef({ key: null, insert: null });
  const editorRequestId = useRef(0);
  const revealedInitial = useRef(false);
  const searchChats = useCallback((query, projectIds) => api.searchChats({ query, projectIds }), []);
  const handleVoiceFocus = useCallback((key, insert) => {
    if (!insert) {
      if (voiceTargetRef.current.key === key) voiceTargetRef.current = { key: null, insert: null };
      setVoiceActiveKey((current) => (current === key ? null : current));
      return;
    }
    voiceTargetRef.current = { key, insert };
    setVoiceActiveKey(key);
  }, []);
  const voice = useVoiceInput({
    onTranscript: (transcript) => {
      const insert = voiceTargetRef.current?.insert;
      if (insert) {
        const result = insert(transcript);
        if (result?.inserted) return result;
      }
      return { inserted: false };
    },
  });
  const dictationShortcut = modLabel === '⌘' ? '⌘⇧D' : 'Ctrl+Shift+D';
  const thread = state.current;
  const activeAgent = state.activeAgent ?? null;
  const viewingAgent = Boolean(activeAgent);
  const current = activeAgent ?? thread;
  const sidebarModel = useMemo(
    () =>
      buildProjectSidebar({
        projects: state.projects ?? [],
        history: state.history ?? [],
        drafts: state.drafts ?? [],
        scopeProjectIds: sidebar.scopeProjectIds,
        collapsedProjectIds: sidebar.collapsedProjectIds,
        currentId: thread?.id ?? null,
        projectOrder: sidebar.projectOrder,
        chatOrder: sidebar.chatOrder,
      }),
    [
      state.projects,
      state.history,
      state.drafts,
      sidebar.scopeProjectIds,
      sidebar.collapsedProjectIds,
      sidebar.projectOrder,
      sidebar.chatOrder,
      thread?.id,
    ],
  );
  const workspaceProject = (state.projects ?? []).find((project) => project.id === state.currentProjectId);
  const workspaceRoot = workspaceProject?.workspaceRoot ?? current?.directory ?? '';
  const workspaceName = workspaceProject?.title?.trim() || (workspaceRoot ? formatDirectory(workspaceRoot) : '');
  const workspaceThreadsById = useMemo(() => {
    const list = Array.isArray(state.workspace?.threads) ? state.workspace.threads : [];
    return new Map(list.filter((entry) => entry?.id).map((entry) => [entry.id, entry]));
  }, [state.workspace]);
  const workspaceFocusedPaneId = focusedPaneIdOf(state.workspace?.layout);
  const workspaceVoiceActiveKey =
    focusedPaneVoiceKey(state.workspace?.layout, workspaceFocusedPaneId) ?? voiceActiveKey;

  useEffect(() => {
    let changed = false;
    const update = (value) => {
      changed = true;
      setState(value);
    };
    const unsubscribe = api.subscribe(update);
    api
      .snapshot()
      .then((value) => {
        if (!changed) update(value);
      })
      .catch((error) => setLocalError(error.message));
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (revealedInitial.current || !state.currentProjectId || !(state.projects?.length > 0)) return;
    revealedInitial.current = true;
    sidebarRevealProject(state.currentProjectId);
  }, [state.currentProjectId, state.projects, sidebarRevealProject]);

  async function run(action) {
    setLocalError('');
    try {
      await action();
    } catch (error) {
      setLocalError(error.message);
    }
  }

  function toggleBrowserPanel() {
    if (browserOpen) {
      void run(() => api.workspace.updateBrowser({ open: false }));
      return;
    }
    setRightPanelOpen(false);
    void run(() => api.workspace.updateBrowser({ open: true }));
  }

  function toggleThreadDetails() {
    if (threadDetailsVisible) {
      setRightPanelOpen(false);
      return;
    }
    if (browserOpen) void run(() => api.workspace.updateBrowser({ open: false }));
    if (!rightPanelOpen) setRightPanelOpen(true);
  }

  function focusComposer() {
    requestAnimationFrame(() => {
      const composer = document.querySelector('.chat-pane .composer textarea');
      composer?.focus();
    });
  }

  function focusPaneComposer() {
    requestAnimationFrame(() => {
      const composer = document.querySelector('.workspace-pane.focused .composer textarea');
      composer?.focus();
    });
  }

  async function startNewChat(projectId) {
    manager.close();
    if (!projectId) return null;
    sidebar.revealProject(projectId);
    sidebar.expandProject(projectId);
    if (sidebar.isNarrow) sidebar.closeOverlay();
    if (grid.gridMode) {
      voice.cancel();
      setEditorOpen(false);
      if (projectId !== state.currentProjectId) await api.projects.open(projectId);
      await api.workspace.newThread();
      focusPaneComposer();
      return null;
    }
    await api.projects.newChat(projectId);
    const next = await api.snapshot();
    grid.setGridMode(false);
    setEditorOpen(false);
    setSpawnResetKey((value) => value + 1);
    return next.current?.id ?? null;
  }

  async function clearCurrentChat() {
    const previousId = state.current?.id;
    const nextId = await startNewChat(state.currentProjectId);
    if (previousId) drafts.delete(previousId);
    if (nextId) drafts.delete(nextId);
    return nextId;
  }

  async function handleSpawned() {
    if (grid.gridMode) return;
    setRightPanelOpen(true);
    if (browserOpen) await api.workspace.updateBrowser({ open: false });
  }

  function startSidebarNewChat(projectId) {
    if (!projectId) return;
    void run(() => startNewChat(projectId));
  }

  function openSidebarChat(chatId, projectId) {
    manager.close();
    sidebar.revealProject(projectId);
    if (sidebar.isNarrow) sidebar.closeOverlay();
    setEditorOpen(false);
    void run(async () => {
      if (grid.gridMode) {
        voice.cancel();
        if (isDraftId(state.drafts, chatId)) {
          if (projectId && projectId !== state.currentProjectId) await api.projects.open(projectId);
          focusPaneComposer();
          return;
        }
        await api.workspace.openThread(chatId);
        focusPaneComposer();
        return;
      }
      await api.open(chatId);
      grid.setGridMode(false);
      focusComposer();
    });
  }

  function toggleWorkspace() {
    const next = !grid.gridMode;
    voice.cancel();
    if (!next) {
      grid.setGridMode(false);
      return;
    }
    setSettingsOpen(false);
    setUsageOpen(false);
    setEditorOpen(false);
    grid.setGridMode(true);
    void run(async () => {
      if (state.selectedAgentId) await api.agents.select(null);
      const currentThread = state.current;
      if (currentThread && (state.history ?? []).some((entry) => entry.id === currentThread.id)) {
        await api.workspace.openThread(currentThread.id);
      }
    });
  }

  function toggleWorkspaceForProject(projectId) {
    if (manager.active) {
      void run(() => api.projects.open(projectId));
      return;
    }
    if (grid.gridMode && state.currentProjectId === projectId) {
      voice.cancel();
      grid.setGridMode(false);
      return;
    }
    void run(async () => {
      voice.cancel();
      setEditorOpen(false);
      let snapshotState = state;
      if (state.currentProjectId !== projectId) {
        await api.projects.open(projectId);
        snapshotState = await api.snapshot();
      }
      if (state.selectedAgentId || snapshotState.selectedAgentId) await api.agents.select(null);
      const currentThread = snapshotState.current;
      if (currentThread && (snapshotState.history ?? []).some((entry) => entry.id === currentThread.id)) {
        await api.workspace.openThread(currentThread.id);
      }
      grid.setGridMode(true);
    });
  }

  function openInEditor(path, options = {}) {
    if (!path) return;
    voice.cancel();
    const id = ++editorRequestId.current;
    setEditorOpen(true);
    setEditorRequest({ id, path, line: options.line ?? null });
  }

  function toggleEditor() {
    if (editorOpen) {
      setEditorOpen(false);
      if (!grid.gridMode) focusComposer();
      return;
    }
    voice.cancel();
    setEditorOpen(true);
  }

  function focusWorkspacePane(paneId) {
    if (!paneId || paneId === workspaceFocusedPaneId) return undefined;
    return run(() => api.workspace.focusPane(paneId));
  }

  function maximizePane(paneId) {
    voice.cancel();
    return run(async () => {
      await api.workspace.focusPane(paneId);
      grid.setGridMode(false);
      setEditorOpen(false);
    });
  }

  async function addProject(path) {
    const result = await api.projects.create({ workspaceRoot: path });
    const projectId = result.project.id;
    if (result.created) await api.projects.newChat(projectId);
    else await api.projects.open(projectId);
    sidebar.expandProject(projectId);
    sidebar.revealProject(projectId);
    if (sidebar.isNarrow) sidebar.closeOverlay();
    setProjectFinderOpen(false);
  }

  function deleteProject(id, chatCount) {
    return run(async () => {
      const wasCurrentProject = state.currentProjectId === id;
      const removedChatIds = [
        ...(state.history ?? []).filter((chatRecord) => chatRecord.projectId === id).map((chatRecord) => chatRecord.id),
        ...(state.drafts ?? []).filter((draft) => draft.projectId === id).map((draft) => draft.id),
      ];
      await api.projects.remove({ id, force: chatCount > 0 });
      for (const chatId of removedChatIds) drafts.delete(chatId);
      sidebar.forgetProject(id);
      const next = await api.snapshot();
      if (wasCurrentProject) sidebar.revealProject(next.currentProjectId);
    });
  }

  function renameChat(id, title) {
    return run(() => api.rename(id, title));
  }

  function updateThreadSummary(id) {
    return run(async () => {
      const result = await api.updateThreadSummary(id);
      if (result?.status === 'failed') {
        throw new Error(result.message || 'Could not update the thread summary.');
      }
    });
  }

  function removeChat(id) {
    return run(async () => {
      const wasCurrent = state.current?.id === id;
      await api.remove(id);
      drafts.delete(id);
      const next = await api.snapshot();
      if (wasCurrent) sidebar.revealProject(next.currentProjectId);
    });
  }

  function openSettings(section = 'general') {
    voice.cancel();
    setUsageOpen(false);
    setSettingsSection(section);
    setSettingsOpen(true);
  }

  function openUsage() {
    voice.cancel();
    setSettingsOpen(false);
    setUsageOpen(true);
  }

  async function handoffAgent(id) {
    if (handoffAgentId) return;
    setHandoffAgentId(id);
    try {
      await run(() => api.agents.handoff(id));
    } finally {
      setHandoffAgentId(null);
    }
  }

  const manager = useProjectWorkflows(state, (chatId, paneId) => {
    setRightPanelOpen(true, chatId);
    if (browserOpen) void api.workspace.updateBrowser({ open: false });
    if (paneId) void maximizePane(paneId);
  });
  const workflowDocs = manager.docs;
  const [closeConfirm, setCloseConfirm] = useState(false);
  useEffect(() => {
    const unsubscribe = api.app.onCloseRequest(() => {
      if (hasUnsavedWorkflowEdits(workflowDocs)) setCloseConfirm(true);
      else api.app.closeDecision(true);
    });
    return unsubscribe;
  }, [workflowDocs]);
  return (
    <WorkflowContext.Provider value={manager}>
      <div
        className={'shell' + (grid.gridMode ? ' shell-workspace' : !current?.turns.length ? ' shell-empty' : '')}
        onKeyDown={(event) => {
          if (
            event.target instanceof Element &&
            event.target.closest('.settings-dialog, .usage-dialog, .changes-dialog')
          )
            return;
          if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
          if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'd') {
            event.preventDefault();
            if (editorOpen) return;
            if (!event.repeat && !settingsOpen) voice.toggle();
            return;
          }
          if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'g') {
            event.preventDefault();
            if (!event.repeat && !settingsOpen) toggleWorkspace();
            return;
          }
          if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'b') {
            if (event.repeat) return;
            event.preventDefault();
            sidebar.toggleSidebar();
            return;
          }
          if (event.key === 'Escape') {
            if (voice.phase === 'recording' || voice.phase === 'starting' || voice.sendPending) {
              event.preventDefault();
              event.stopPropagation();
              voice.cancel();
              return;
            }
            if (sidebar.isNarrow && sidebar.overlayOpen) {
              sidebar.closeOverlay();
              return;
            }
          }
          if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'n') {
            event.preventDefault();
            if (!event.repeat) void run(() => startNewChat(state.currentProjectId));
          }
        }}
      >
        <TitleBar
          sidebarVisible={sidebar.visible}
          onToggleSidebar={sidebar.toggleSidebar}
          rightPanelOpen={!manager.active && threadDetailsVisible}
          onToggleRightPanel={() => {
            manager.close();
            toggleThreadDetails();
          }}
          browserOpen={browserOpen}
          onToggleBrowser={() => {
            manager.close();
            toggleBrowserPanel();
          }}
          editorOpen={editorOpen}
          onToggleEditor={() => {
            manager.close();
            toggleEditor();
          }}
          managerActive={manager.active}
          onManager={() => {
            voice.cancel();
            if (manager.active) manager.close();
            else void manager.open();
          }}
          workspaceMode={!manager.active && grid.gridMode}
          onToggleWorkspace={() => {
            manager.close();
            toggleWorkspace();
          }}
          onMinimize={() => void api.window('minimize')}
          onMaximize={() => void api.window('maximize')}
          onClose={() => void api.window('close')}
        />

        {settingsOpen && (
          <SettingsDialog
            initialSection={settingsSection}
            returnFocusRef={settingsButton}
            onClose={() => setSettingsOpen(false)}
            renderSection={(section) => {
              if (section === 'general') {
                return (
                  <GeneralSettings
                    backgroundCompaction={state.backgroundCompaction}
                    followUpBehavior={state.followUpBehavior ?? 'steer'}
                    agentPoke={state.agentPoke}
                    onToggleBackgroundCompaction={() =>
                      void run(() => api.backgroundCompaction(!state.backgroundCompaction.enabled))
                    }
                    onChangeFollowUpBehavior={(value) => void run(() => api.setFollowUpBehavior(value))}
                    onToggleAgentPoke={() => void run(() => api.agentPoke({ enabled: !state.agentPoke?.enabled }))}
                    onToggleAgentPokeAutoStart={() =>
                      void run(() => api.agentPoke({ autoStart: !state.agentPoke?.autoStart }))
                    }
                  />
                );
              }
              if (section === 'providers') {
                return (
                  <ProviderSettings
                    snapshot={state}
                    onRefresh={() => api.refresh()}
                    onSetEnabled={(input) => api.setProviderEnabled(input)}
                    onSetDefault={(value) => api.setNewThreadDefault(value)}
                  />
                );
              }
              if (section === 'about') return <AboutSettings />;
              if (section === 'voice') return <VoiceSettings />;
              return null;
            }}
          />
        )}

        {usageOpen && <UsageDialog onClose={() => setUsageOpen(false)} returnFocusRef={usageButton} />}
        {closeConfirm && (
          <ConfirmDialog
            title="Discard unsaved workflow edits?"
            message="The Workflow editor has unsaved changes. Discard them and close GolemCode?"
            confirmLabel="Discard and close"
            cancelLabel="Keep editing"
            onCancel={() => {
              setCloseConfirm(false);
              api.app.closeDecision(false);
            }}
            onConfirm={() => {
              setCloseConfirm(false);
              api.app.closeDecision(true);
            }}
          />
        )}
        {projectFinderOpen && (
          <ProjectFinder projects={api.projects} onAdd={addProject} onClose={() => setProjectFinderOpen(false)} />
        )}

        <div className="workspace">
          {sidebar.visible && (
            <ProjectSidebar
              sidebarProjects={sidebarModel.projects}
              allProjects={state.projects ?? []}
              allProjectIds={sidebarModel.allProjectIds}
              currentProjectId={state.currentProjectId}
              workspaceMode={grid.gridMode}
              onToggleWorkspace={toggleWorkspaceForProject}
              scopeProjectIds={sidebarModel.scopeProjectIds}
              busy={false}
              width={sidebar.sidebarWidth}
              isNarrow={sidebar.isNarrow}
              overlayOpen={sidebar.overlayOpen}
              draftPreviews={{
                currentId: viewingAgent ? null : (thread?.id ?? null),
                currentDraft: viewingAgent ? undefined : focusedDraft,
                cachedDrafts: drafts,
              }}
              onSetWidth={sidebar.setSidebarWidth}
              onResetWidth={sidebar.resetSidebarWidth}
              onCloseOverlay={sidebar.closeOverlay}
              onToggleProject={sidebar.toggleProjectCollapsed}
              onNewChat={startSidebarNewChat}
              onOpenChat={openSidebarChat}
              onAddProject={() => setProjectFinderOpen(true)}
              onDeleteProject={deleteProject}
              onRenameChat={renameChat}
              onUpdateThreadSummary={updateThreadSummary}
              onRemoveChat={removeChat}
              onSetScope={sidebar.setScopeProjectIds}
              onToggleScope={sidebar.toggleScopeProject}
              onReorderProjects={sidebar.setProjectOrder}
              onReorderChats={sidebar.setChatOrder}
              onOpenSettings={() => openSettings('general')}
              settingsButtonRef={settingsButton}
              onOpenUsage={() => openUsage()}
              usageButtonRef={usageButton}
              onSearchChats={searchChats}
              searchHistory={sidebar.searchHistory}
              onRememberSearch={sidebar.rememberSearch}
              onClearSearchHistory={sidebar.clearSearchHistory}
            />
          )}
          {manager.active && <WorkflowManager key={'workflows-' + state.currentProjectId} />}
          <div
            inert={manager.active}
            style={manager.active ? { display: 'none' } : undefined}
            className={'chat-pane' + (grid.gridMode ? ' workspace-mode' : '') + (editorOpen ? ' editor-open' : '')}
          >
            {grid.gridMode ? (
              <WorkspacePanes
                project={{ id: state.currentProjectId, title: workspaceName, workspaceRoot }}
                layout={state.workspace?.layout}
                threads={workspaceThreadsById}
                snapshot={state}
                drafts={drafts}
                questionDrafts={questionDrafts}
                voice={voice}
                voiceActiveKey={workspaceVoiceActiveKey}
                dictationShortcut={dictationShortcut}
                error={localError}
                onDismissError={localError ? () => setLocalError('') : undefined}
                onRetryConnection={() => void run(() => api.refresh())}
                onRecoverStorage={() => void run(() => api.recoverStorage())}
                onFocusPane={focusWorkspacePane}
                onSplitPane={(paneId, direction) => void run(() => api.workspace.splitPane(paneId, direction))}
                onClosePane={(paneId) => void run(() => api.workspace.closePane(paneId))}
                onResetPane={(paneId) => void run(() => api.workspace.resetPane(paneId))}
                onResizeSplit={(splitId, ratio) => void run(() => api.workspace.resizeSplit(splitId, ratio))}
                onMaximizePane={maximizePane}
                onOpenSettings={openSettings}
                onOpenFile={openInEditor}
                onRenameThread={(id, title) => void renameChat(id, title)}
                onRemoveThread={(id) => void removeChat(id)}
                onUpdateThreadSummary={(id) => void updateThreadSummary(id)}
                onVoiceFocus={handleVoiceFocus}
              />
            ) : (
              <>
                {viewingAgent && activeAgent && (
                  <AgentBar
                    threadTitle={thread?.title ?? 'Thread'}
                    agentTitle={activeAgent.title}
                    onBack={() => void run(() => api.agents.select(null))}
                  />
                )}
                <ThreadPane
                  snapshot={state}
                  thread={current}
                  mode="focused"
                  targetId={null}
                  paneId={null}
                  project={{ id: state.currentProjectId, title: workspaceName, workspaceRoot: workspaceRoot }}
                  draftKey={current?.id ?? null}
                  drafts={drafts}
                  questionDrafts={questionDrafts}
                  voice={voice}
                  voiceKey={current?.id ?? null}
                  voiceActive
                  onVoiceFocus={handleVoiceFocus}
                  dictationShortcut={dictationShortcut}
                  onOpenSettings={openSettings}
                  onOpenFile={openInEditor}
                  onFocus={noop}
                  onMaximize={noop}
                  onClear={clearCurrentChat}
                  onSpawned={handleSpawned}
                  onDraftChange={setFocusedDraft}
                  onError={setLocalError}
                  error={localError}
                  spawnResetKey={spawnResetKey}
                />
              </>
            )}
            <EditorPane
              open={editorOpen}
              projectId={state.currentProjectId}
              projectTitle={workspaceProject?.title ?? ''}
              request={editorRequest}
            />
          </div>
          <RightPanel
            open={!manager.active && !grid.gridMode && !editorOpen && threadDetailsVisible}
            agents={state.agents ?? []}
            selectedAgentId={state.selectedAgentId ?? null}
            handoffAgentId={handoffAgentId}
            threadId={thread?.id ?? null}
            threadTitle={thread?.title ?? ''}
            workflowStatus={state.workflows?.[thread?.id]}
            summary={thread?.summary ?? ''}
            summaryUpdated={thread?.summaryUpdated ?? null}
            summaryRegenerating={Boolean(state.summaryRegenerating)}
            summaryHasContext={Boolean(
              thread &&
              ((thread.turns?.length ?? 0) > 0 || (thread.queue?.length ?? 0) > 0 || (state.agents?.length ?? 0) > 0),
            )}
            onUpdateThreadSummary={() => {
              if (thread?.id) void updateThreadSummary(thread.id);
            }}
            onSelect={(id) => void run(() => api.agents.select(id))}
            onStop={(id) => void run(() => api.agents.stop(id))}
            onHandoff={(id) => handoffAgent(id)}
            onRemove={(id) => void run(() => api.agents.remove(id))}
          />
          <BrowserPanel
            key={state.currentProjectId ?? 'none'}
            open={!manager.active && browserVisible}
            projectId={state.currentProjectId}
            browser={browserState}
            onUpdate={(patch) => void run(() => api.workspace.updateBrowser(patch))}
            onNewTab={() => void run(() => api.workspace.newBrowserTab())}
            onActivateTab={(tabId) => void run(() => api.workspace.activateBrowserTab(tabId))}
            onCloseTab={(tabId) => void run(() => api.workspace.closeBrowserTab(tabId))}
            onNavigateTab={(tabId, url) => void run(() => api.workspace.navigateBrowserTab({ tabId, url }))}
            onSetTabTitle={(tabId, title) => void run(() => api.workspace.setBrowserTabTitle({ tabId, title }))}
            onOpenExternal={(url) => void run(() => api.openExternal(url))}
            onClose={() => void run(() => api.workspace.updateBrowser({ open: false }))}
          />
        </div>
      </div>
    </WorkflowContext.Provider>
  );
}
