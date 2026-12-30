import { defaultBrowserState } from '../shared/browser.js';
import { BrowserPanel } from './components/BrowserPanel.jsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AgentBar } from './components/AgentBar.jsx';
import { EditorPane } from './components/editor/EditorPane.jsx';
import { modelKey } from './components/ModelPicker.jsx';
import { ProjectSidebar } from './components/sidebar/ProjectSidebar.jsx';
import { AboutSettings } from './components/settings/AboutSettings.jsx';
import { GeneralSettings } from './components/settings/GeneralSettings.jsx';
import { SettingsDialog } from './components/settings/SettingsDialog.jsx';
import { UsageDialog } from './components/UsageDialog.jsx';
import { WorkspaceChangesDialog } from './components/WorkspaceChangesDialog.jsx';
import { VoiceSettings } from './components/settings/VoiceSettings.jsx';
import { RightPanel } from './components/RightPanel.jsx';
import { ThreadPane } from './components/ThreadPane.jsx';
import { TitleBar } from './components/TitleBar.jsx';
import { WorkspaceView } from './components/WorkspaceView.jsx';
import { useEditorOpenState } from './hooks/useEditorOpenState.js';
import { useGridState } from './hooks/useGridState.js';
import { useRightPanelState } from './hooks/useRightPanelState.js';
import { useSidebarState } from './hooks/useSidebarState.js';
import { useVoiceInput } from './hooks/useVoiceInput.js';
import { browserPanelVisible } from './lib/browserPanel.js';
import { formatDirectory } from './lib/format.js';
import { buildProjectSidebar } from './lib/projectSidebar.js';
import { orderWorkspaceThreads } from './lib/workspaceThreads.js';
import { workspaceQuickSendInput } from './lib/workspaceQuickChat.js';

const api = window.golem;
const modLabel = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
const noop = () => {};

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
  const { editorOpen: editorOpenPreference, setEditorOpen } = useEditorOpenState();
  const editorOpen = editorOpenPreference && !grid.gridMode;
  const browserState = state.workspace?.browser ?? defaultBrowserState();
  const browserOpen = Boolean(browserState.open);
  const browserVisible = browserPanelVisible({ browserOpen, editorOpen });
  const threadDetailsVisible = Boolean(rightPanelOpen && !browserOpen);
  const sidebarRevealProject = sidebar.revealProject;
  const [localError, setLocalError] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState('general');
  const [usageOpen, setUsageOpen] = useState(false);
  const [changesThread, setChangesThread] = useState(null);
  const [editorRequest, setEditorRequest] = useState(null);
  const [handoffAgentId, setHandoffAgentId] = useState(null);
  const [focusedDraft, setFocusedDraft] = useState({ text: '', attachments: [] });
  const [spawnResetKey, setSpawnResetKey] = useState(0);
  const [questionDrafts] = useState(() => ({}));
  const [drafts] = useState(() => new Map());
  const settingsButton = useRef(null);
  const usageButton = useRef(null);
  const workspaceVoiceInsertRef = useRef(null);
  const voiceTargetRef = useRef({ key: null, insert: null });
  const editorRequestId = useRef(0);
  const revealedInitial = useRef(false);
  const searchChats = useCallback((query, projectIds) => api.searchChats({ query, projectIds }), []);
  const handleVoiceFocus = useCallback((key, insert) => {
    if (!insert) {
      if (voiceTargetRef.current.key === key) voiceTargetRef.current = { key: null, insert: null };
      return;
    }
    voiceTargetRef.current = { key, insert };
  }, []);
  const voice = useVoiceInput({
    onTranscript: (transcript) => {
      if (grid.gridMode && workspaceVoiceInsertRef.current) {
        const result = workspaceVoiceInsertRef.current(transcript);
        if (result?.inserted) return result;
      }
      const insert = voiceTargetRef.current?.insert;
      if (insert) {
        const result = insert(transcript);
        if (result) return result;
      }
      return { inserted: false };
    },
  });
  const registerWorkspaceVoice = useCallback((insert) => {
    workspaceVoiceInsertRef.current = insert;
  }, []);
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
  const workspaceGroup = sidebarModel.projects.find((entry) => entry.project.id === state.currentProjectId);
  const workspaceOrder = workspaceGroup
    ? [...workspaceGroup.chats.map((chat) => chat.id), ...(workspaceGroup.draft ? [workspaceGroup.draft.id] : [])]
    : [];
  const workspaceThreads = orderWorkspaceThreads(state.workspace?.threads ?? [], workspaceOrder);
  const workspaceProject = (state.projects ?? []).find((project) => project.id === state.currentProjectId);
  const workspaceRoot = workspaceProject?.workspaceRoot ?? current?.directory ?? '';
  const workspaceName = workspaceProject?.title?.trim() || (workspaceRoot ? formatDirectory(workspaceRoot) : '');
  const selection = current?.selection;
  const selected =
    state.models.find((model) => selection && modelKey(model) === modelKey(selection)) ??
    state.models.find((model) => model.isDefault) ??
    state.models[0];
  const variant =
    selected && selection && modelKey(selected) === modelKey(selection) && selected.variants.includes(selection.variant)
      ? selection.variant
      : '';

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

  useEffect(() => {
    if (grid.gridMode && editorOpenPreference) setEditorOpen(false);
  }, [grid.gridMode, editorOpenPreference, setEditorOpen]);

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

  async function startNewChat(projectId) {
    if (!projectId) return null;
    sidebar.revealProject(projectId);
    sidebar.expandProject(projectId);
    if (sidebar.isNarrow) sidebar.closeOverlay();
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
    setRightPanelOpen(true);
    if (browserOpen) await api.workspace.updateBrowser({ open: false });
  }

  function startSidebarNewChat(projectId) {
    if (!projectId) return;
    void run(() => startNewChat(projectId));
  }

  function openSidebarChat(chatId, projectId) {
    sidebar.revealProject(projectId);
    if (sidebar.isNarrow) sidebar.closeOverlay();
    setEditorOpen(false);
    void run(async () => {
      await api.open(chatId);
      grid.setGridMode(false);
      focusComposer();
    });
  }

  function toggleWorkspace() {
    const next = !grid.gridMode;
    voice.cancel();
    if (next) {
      setEditorOpen(false);
      if (state.selectedAgentId) void run(() => api.agents.select(null));
    }
    grid.setGridMode(next);
  }

  function toggleWorkspaceForProject(projectId) {
    if (grid.gridMode && state.currentProjectId === projectId) {
      grid.setGridMode(false);
      return;
    }
    void run(async () => {
      if (state.currentProjectId !== projectId) await api.projects.open(projectId);
      voice.cancel();
      setEditorOpen(false);
      if (state.selectedAgentId) await api.agents.select(null);
      grid.setGridMode(true);
    });
  }

  function openInEditor(path, options = {}) {
    if (!path) return;
    voice.cancel();
    const id = ++editorRequestId.current;
    grid.setGridMode(false);
    setEditorOpen(true);
    setEditorRequest({ id, path, line: options.line ?? null });
  }

  function toggleEditor() {
    if (editorOpenPreference) {
      setEditorOpen(false);
      if (!grid.gridMode) focusComposer();
      return;
    }
    voice.cancel();
    grid.setGridMode(false);
    setEditorOpen(true);
  }

  async function openWorkspaceThread(id) {
    if (state.selectedAgentId) await api.agents.select(null);
    if (state.current?.id !== id) await api.open(id);
    voice.cancel();
    grid.setGridMode(false);
    focusComposer();
  }

  async function createWorkspaceThread({ text, attachments = [], model, variant: effort = '' }) {
    const clean = String(text ?? '').trim();
    if (!clean && !attachments.length) throw new Error('Describe what the thread should do.');
    if (!model) throw new Error('Choose an available model.');
    const projectId = state.currentProjectId ?? state.current?.projectId;
    if (!projectId) throw new Error('Open a project first.');
    await api.projects.newChat(projectId);
    setSpawnResetKey((value) => value + 1);
    await api.send({
      text: clean,
      attachments,
      model: {
        id: model.id,
        providerID: model.providerID,
        instanceId: model.instanceId,
        ...(effort ? { variant: effort } : {}),
      },
      mode: 'auto',
    });
  }

  async function sendWorkspaceMessage({ chatId, text, model, variant = '' }) {
    const input = workspaceQuickSendInput({ chatId, text, model, variant });
    if (!input) throw new Error('Enter a message.');
    return api.send(input);
  }

  function addProject() {
    void run(async () => {
      const path = await api.projects.pickFolder();
      if (!path) return;
      const result = await api.projects.create({ workspaceRoot: path });
      const projectId = result.project.id;
      if (result.created) await api.projects.newChat(projectId);
      else await api.projects.open(projectId);
      sidebar.expandProject(projectId);
      sidebar.revealProject(projectId);
      if (sidebar.isNarrow) sidebar.closeOverlay();
    });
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
    setChangesThread(null);
    setSettingsSection(section);
    setSettingsOpen(true);
  }

  function openUsage() {
    voice.cancel();
    setSettingsOpen(false);
    setChangesThread(null);
    setUsageOpen(true);
  }

  function openWorkspaceChanges(threadId) {
    const target = workspaceThreads.find((thread) => thread.id === threadId);
    voice.cancel();
    setSettingsOpen(false);
    setUsageOpen(false);
    setChangesThread({ id: threadId, title: target?.title ?? 'Untitled thread' });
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

  return (
    <div
      className={'shell' + (grid.gridMode ? ' shell-workspace' : !current?.turns.length ? ' shell-empty' : '')}
      onKeyDown={(event) => {
        if (event.target instanceof Element && event.target.closest('.settings-dialog, .usage-dialog, .changes-dialog'))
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
        rightPanelOpen={threadDetailsVisible}
        onToggleRightPanel={toggleThreadDetails}
        browserOpen={browserOpen}
        onToggleBrowser={toggleBrowserPanel}
        editorOpen={editorOpen}
        onToggleEditor={toggleEditor}
        workspaceMode={grid.gridMode}
        onToggleWorkspace={toggleWorkspace}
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
            if (section === 'about') return <AboutSettings />;
            if (section === 'voice') return <VoiceSettings />;
            return null;
          }}
        />
      )}

      {usageOpen && <UsageDialog onClose={() => setUsageOpen(false)} returnFocusRef={usageButton} />}
      {changesThread && (
        <WorkspaceChangesDialog
          threadId={changesThread.id}
          threadTitle={changesThread.title}
          signature={(() => {
            const live = workspaceThreads.find((thread) => thread.id === changesThread.id);
            const changes = live?.changes;
            return changes ? `${changes.files}:${changes.additions}:${changes.deletions}` : '';
          })()}
          onClose={() => setChangesThread(null)}
        />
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
            onAddProject={addProject}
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
        <div className={'chat-pane' + (grid.gridMode ? ' workspace-mode' : '') + (editorOpen ? ' editor-open' : '')}>
          {grid.gridMode && (
            <WorkspaceView
              projectTitle={workspaceProject?.title ?? 'Workspace'}
              threads={workspaceThreads}
              currentId={state.current?.id}
              models={state.models}
              defaultModel={selected}
              defaultVariant={variant}
              voice={voice}
              dictationShortcut={dictationShortcut}
              error={localError}
              onDismissError={() => setLocalError('')}
              onOpenThread={(id) => run(() => openWorkspaceThread(id))}
              onCreateThread={createWorkspaceThread}
              onSendMessage={sendWorkspaceMessage}
              onPickFiles={(limit) => api.pickFiles(limit)}
              onOpenSettings={openSettings}
              registerVoiceInsert={registerWorkspaceVoice}
              onRenameThread={(id, title) => void renameChat(id, title)}
              onRemoveThread={(id) => void removeChat(id)}
              onUpdateThreadSummary={updateThreadSummary}
              onOpenChanges={openWorkspaceChanges}
            />
          )}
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
            hidden={grid.gridMode}
            spawnResetKey={spawnResetKey}
          />
          <EditorPane
            open={editorOpen}
            projectId={state.currentProjectId}
            projectTitle={workspaceProject?.title ?? ''}
            request={editorRequest}
          />
        </div>
        <RightPanel
          open={!grid.gridMode && !editorOpen && threadDetailsVisible}
          agents={state.agents ?? []}
          selectedAgentId={state.selectedAgentId ?? null}
          handoffAgentId={handoffAgentId}
          threadId={thread?.id ?? null}
          threadTitle={thread?.title ?? ''}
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
          open={browserVisible}
          projectId={state.currentProjectId}
          browser={browserState}
          onUpdate={(patch) => void run(() => api.workspace.updateBrowser(patch))}
          onNewTab={() => void run(() => api.workspace.newBrowserTab())}
          onActivateTab={(tabId) => void run(() => api.workspace.activateBrowserTab(tabId))}
          onCloseTab={(tabId) => void run(() => api.workspace.closeBrowserTab(tabId))}
          onNavigateTab={(tabId, url) => void run(() => api.workspace.navigateBrowserTab({ tabId, url }))}
          onSetTabTitle={(tabId, title) => void run(() => api.workspace.setBrowserTabTitle({ tabId, title }))}
          onOpenExternal={(url) => void run(() => api.openExternal(url))}
        />
      </div>
    </div>
  );
}
