import { Workflow } from './workflow.mjs';
import { randomUUID } from 'node:crypto';
import { existsSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  PROVIDER_ERROR_CODES,
  isProviderError,
  modelKey,
  providerCapabilities as defaultProviderCapabilities,
  selectionInstanceId,
} from '../providers/contracts.mjs';
import { Store } from '../storage/index.mjs';
import {
  activeAgentRecord,
  agentsForRoot,
  agentStatus,
  agentStatusForRoot,
  agentSummary,
  cancelAgentForRoot,
  flushAgentInjections,
  handoffAgent,
  queueAgentCompletion,
  queueAgentPoke,
  queueOrDeferAgentCompletion,
  removeAgent,
  removeAgentForRoot,
  selectAgent,
  spawnAgent,
  spawnAgentForRoot,
} from './agents.mjs';
import { prepareAttachments } from './attachments.mjs';
import { applyRunEvent } from './events.mjs';
import { PERMISSION_LEVELS, normalizePermissionLevel, permissionLevel } from './permissions.mjs';
import {
  activeProviderThread,
  buildProviderHandoff,
  hydrateProviderThreads,
  selectProviderThreadForTurn,
  setProviderThreadNative,
} from './providerThreads.mjs';
import {
  createProject,
  deleteProject,
  forgetProjectDraft,
  hydrateLoaded,
  isProjectDraft,
  listProjects,
  newChat,
  openChat,
  openProject,
  projectDraftsForSnapshot,
  removeChat,
} from './projects.mjs';
import { interruptForClose, pendingResumeRecords, prepareRecoveryOnInit, resumeInterruptedTurn } from './recovery.mjs';
import {
  beginQueuedEdit,
  cancelQueuedEdit,
  drainQueue,
  editQueued,
  persistQueue,
  removeQueued,
  reorderQueued,
  scheduleDrain,
  sendMessage,
  sendQueuedNow,
  steerMessage,
} from './queue.mjs';
import { blankChat } from './state.mjs';
import { collectSessionChangeStats, combineSessionChangeStats, summarizeNodeChanges } from './sessionChanges.mjs';
import { SUMMARY_IDLE_DELAY_MS, hasCompletedSummaryContext, hasSessionSummaryContext } from './summary.mjs';
import { searchChats as searchRecords } from './search.mjs';
import { buildThreadUpdatePrompt, parseThreadUpdate } from './threadUpdate.mjs';
import {
  activateBrowserTab as activateBrowserTabForChat,
  addBrowserTab,
  browserSnapshot,
  closeBrowserTab as closeBrowserTabForChat,
  navigateBrowserTab as navigateBrowserTabForChat,
  setBrowserTabTitle as setBrowserTabTitleForChat,
  updateBrowserState,
} from './browser.mjs';
import {
  closeWorkspacePane as closeWorkspacePaneController,
  focusWorkspacePane as focusWorkspacePaneController,
  layoutSnapshot,
  newThreadPane as newThreadPaneController,
  openWorkspaceThread as openWorkspaceThreadController,
  pruneThreadFromLayouts as pruneThreadFromLayoutsController,
  resetWorkspacePane as resetWorkspacePaneController,
  resizeWorkspaceSplit as resizeWorkspaceSplitController,
  sendNewThread as sendNewThreadController,
  splitWorkspacePane as splitWorkspacePaneController,
  setWorkspacePaneSelection as setWorkspacePaneSelectionController,
} from './panes.mjs';
import { workspaceSnapshot } from './workspace.mjs';
import { compact, finishCompaction, onCompactionEvent } from './compaction.mjs';
import { withRuntimeInstructions } from './runtimeInstructions.mjs';

export { MAX_FILE_BYTES, MAX_FILES, prepareAttachments } from './attachments.mjs';
export { PERMISSION_LEVELS, permissionLevel } from './permissions.mjs';
export { CLOSE_INTERRUPTION, CONTINUATION_PROMPT, MAX_AUTO_RESUMES } from './recovery.mjs';

function validNewThreadDefault(value) {
  return Boolean(
    value &&
    ['instanceId', 'providerID', 'id'].every((key) => typeof value[key] === 'string' && value[key].trim()) &&
    typeof value.variant === 'string',
  );
}

export class Chat {
  constructor(registry, path, directory, publish = () => {}, mcp = null) {
    this.registry = registry;
    this.mcp = mcp;
    this.workflow = new Workflow(this);
    this.path = path;
    this.publish = publish;
    this.defaultDirectory = directory;
    this.projects = [];
    this.projectDrafts = new Map();
    this.currentProjectId = null;
    this.current = blankChat(directory);
    this.records = [];
    this.agents = [];
    this.runs = new Map();
    this.pendingAgentInjections = new Map();
    this.agentCompletionTurns = new Set();
    this.deferredAgentCompletions = new Map();
    this.compactions = new Map();
    this.threadUpdates = new Map();
    this.draining = new Set();
    this.selectedAgentId = null;
    this.models = [];
    this.providers = this.registry.list?.() ?? [];
    this.newThreadDefault = null;
    this.disabledProviderInstances = new Set();
    this.version = null;
    this.connection = 'connecting';
    this.backgroundCompactionEnabled = true;
    this.agentPokeEnabled = true;
    this.agentPokeAutoStart = true;
    this.followUpBehavior = 'steer';
    this.queueEdit = null;
    this.closing = false;
    this.pendingResumes = new Set();
    this.summaryAutoAttempts = new Set();
    this.summaryIdleTimers = new Map();
    this.changeStatsCache = new WeakMap();
    this.browserStates = new Map();
    this.workspaceLayouts = new Map();
  }

  get run() {
    return this.runOf();
  }

  set run(value) {
    const record = this.activeRecord();
    if (!record) return;
    if (value === undefined || value === null) this.runs.delete(record.id);
    else this.runs.set(record.id, value);
  }

  activeRecord() {
    return activeAgentRecord(this) ?? this.current;
  }

  targetRecord(chatId) {
    if (!chatId) return this.activeRecord();
    const record = this.records.find((entry) => entry.id === chatId && !entry.parentId);
    if (record) return record;
    for (const draft of this.projectDrafts?.values() ?? []) {
      if (draft.id === chatId) return draft;
    }
    if (this.current?.id === chatId && !this.current.parentId) return this.current;
    throw new Error('Chat is unavailable.');
  }

  agentById(id) {
    return (this.agents ?? []).find((agent) => agent.id === id && agent.parentId === this.current?.id);
  }

  runOf(record = this.activeRecord()) {
    return record ? this.runs.get(record.id) : undefined;
  }

  hasActiveRuns() {
    return this.runs.size > 0;
  }

  compactionOf(record = this.activeRecord()) {
    return record ? this.compactions.get(record.id) : undefined;
  }

  setCompaction(record, value) {
    if (!record) return;
    if (value === undefined) this.compactions.delete(record.id);
    else this.compactions.set(record.id, value);
  }

  resumePendingFor(record = this.activeRecord()) {
    return Boolean(record && this.pendingResumes?.has(record.id));
  }

  providerCapabilities(selection) {
    const instanceId = selectionInstanceId(selection);
    const snapshot = this.providers.find((provider) => provider.instanceId === instanceId);
    return snapshot?.capabilities ?? defaultProviderCapabilities();
  }

  normalizeProviderThreads(record) {
    hydrateProviderThreads(record);
    for (const thread of record.providerThreads ?? []) {
      if (thread.permission) thread.permission = permissionLevel(thread.permission);
    }
  }

  /**
   * Creates the GolemCode MCP credential descriptor for a conversation.
   * Providers receive it on startTurn; a failed registration must not block the turn.
   */
  async ensureMcp(chatRecord) {
    if (!this.mcp || !chatRecord) return undefined;
    try {
      const credential = await this.mcp.ensureCredential({
        conversationId: chatRecord.id,
        rootChatId: chatRecord.parentId ?? chatRecord.id,
        projectId: chatRecord.projectId ?? null,
        directory: chatRecord.directory,
        role: chatRecord.parentId ? 'agent' : 'root',
      });
      if (!credential) return undefined;
      return {
        name: credential.serverName,
        directory: chatRecord.directory,
        url: credential.endpoint,
        headers: { Authorization: credential.authorizationHeader },
      };
    } catch {
      return undefined;
    }
  }

  providerRecordById(id) {
    if (!id) return null;
    if (this.current?.id === id) return this.current;
    const record = (this.records ?? []).find((entry) => entry.id === id);
    if (record) return record;
    const agent = (this.agents ?? []).find((entry) => entry.id === id);
    if (agent) return agent;
    for (const draft of this.projectDrafts?.values() ?? []) {
      if (draft.id === id) return draft;
    }
    return null;
  }

  releaseMcp(conversationId) {
    if (!this.mcp || !conversationId) return undefined;
    const removed = this.mcp.revoke(conversationId);
    if (!removed) return removed;
    const record = this.providerRecordById(conversationId);
    if (!record) return removed;
    this.normalizeProviderThreads(record);
    const thread = activeProviderThread(record);
    const capabilities = this.providerCapabilities(thread?.selection ?? record.selection);
    if (thread?.instanceId && capabilities?.mcp === true) {
      try {
        void Promise.resolve(
          this.registry.removeMcpServer({
            instanceId: thread.instanceId,
            name: removed.serverName,
            directory: removed.directory,
          }),
        ).catch(() => {});
      } catch {
        /* MCP cleanup is best effort. */
      }
    }
    return removed;
  }

  removeProviderThreads(record) {
    if (!record) return Promise.resolve();
    this.normalizeProviderThreads(record);
    const tasks = [];
    for (const thread of record.providerThreads ?? []) {
      if (!thread?.instanceId || !thread?.nativeThreadId) continue;
      try {
        const task = this.registry.removeThread({
          instanceId: thread.instanceId,
          threadId: record.id,
          nativeThreadId: thread.nativeThreadId,
        });
        tasks.push(Promise.resolve(task).catch(() => {}));
      } catch {
        /* Provider cleanup is best effort. */
      }
    }
    return Promise.all(tasks);
  }

  async init() {
    try {
      try {
        this.store = new Store(this.path);
      } catch (error) {
        this.storageFailure = 'db';
        throw error;
      }
      const legacy = join(dirname(this.path), 'chats.json');
      try {
        this.store.importLegacy(legacy);
      } catch (error) {
        this.defaultDirectory = this.store.getMeta('default_directory') ?? this.defaultDirectory;
        this.storageFailure = 'legacy';
        throw error;
      }
      const data = this.store.load();
      try {
        const saved = JSON.parse(this.store.getMeta('disabled_provider_instances') ?? '[]');
        if (Array.isArray(saved) && saved.every((id) => typeof id === 'string')) {
          this.disabledProviderInstances = new Set(saved);
        }
      } catch {
        this.disabledProviderInstances = new Set();
      }
      this.backgroundCompactionEnabled = this.store.getMeta('background_compaction') !== 'off';
      this.registry.configureBackgroundCompaction?.(this.backgroundCompactionEnabled);
      try {
        const preference = JSON.parse(this.store.getMeta('new_thread_default') ?? 'null');
        this.newThreadDefault = validNewThreadDefault(preference) ? preference : null;
      } catch {
        this.newThreadDefault = null;
      }
      const followUp = this.store.getMeta('follow_up_behavior');
      if (followUp === 'steer' || followUp === 'queue') this.followUpBehavior = followUp;
      this.agentPokeEnabled = this.store.getMeta('agent_poke') !== 'off';
      this.agentPokeAutoStart = this.store.getMeta('agent_poke_auto_start') !== 'off';
      hydrateLoaded(this, data);
      this.hydrateLoadedProviderThreads();
      prepareRecoveryOnInit(this);
      this.storageFailure = undefined;
    } catch {
      this.store?.close();
      this.store = undefined;
      this.projects = [];
      this.currentProjectId = null;
      this.current = blankChat(this.defaultDirectory);
      this.records = [];
      this.agents = [];
      this.runs = new Map();
      this.pendingAgentInjections = new Map();
      this.agentCompletionTurns = new Set();
      this.deferredAgentCompletions = new Map();
      this.compactions = new Map();
      this.threadUpdates = new Map();
      this.selectedAgentId = null;
      this.pendingResumes = new Set();
      this.summaryAutoAttempts = new Set();
      this.summaryIdleTimers = new Map();
      this.changeStatsCache = new WeakMap();
      this.browserStates = new Map();
      this.workspaceLayouts = new Map();
      this.agentPokeEnabled = true;
      this.agentPokeAutoStart = true;
      this.storageError = 'Chat records could not be opened. The original file was preserved.';
      this.readOnlyRecords = true;
    }
    this.emit();
  }

  hydrateLoadedProviderThreads() {
    const records = [...(this.records ?? []), ...(this.agents ?? []), this.current].filter(Boolean);
    const seen = new Set();
    for (const record of records) {
      if (seen.has(record.id)) continue;
      seen.add(record.id);
      const beforeThreads = Array.isArray(record.providerThreads) ? record.providerThreads.length : 0;
      const beforeActive = record.activeProviderThreadId;
      this.normalizeProviderThreads(record);
      if (
        !beforeThreads ||
        beforeActive !== record.activeProviderThreadId ||
        record.providerThreads.length > beforeThreads
      ) {
        this.persistChat(record);
      }
    }
  }

  interruptForClose() {
    interruptForClose(this);
  }

  async resumeInterruptedTurn(chatRecord = this.current) {
    return resumeInterruptedTurn(this, chatRecord);
  }

  steerable(record = this.activeRecord()) {
    const run = this.runOf(record);
    if (!run) return false;
    const capabilities = this.providerCapabilities(run.providerThread?.selection ?? record.selection);
    return Boolean(
      run?.kind === 'prompt' &&
      run.accepted &&
      run.dispatched &&
      !run.stopping &&
      capabilities?.steering !== false &&
      this.compactionOf(record)?.status !== 'running',
    );
  }

  searchChats(input = {}) {
    return searchRecords({ records: this.records, projects: this.projects }, input);
  }

  updateBrowser(patch) {
    return updateBrowserState(this, patch);
  }

  newBrowserTab(input) {
    return addBrowserTab(this, input);
  }

  activateBrowserTab(tabId) {
    return activateBrowserTabForChat(this, tabId);
  }

  closeBrowserTab(tabId) {
    return closeBrowserTabForChat(this, tabId);
  }

  navigateBrowserTab(input) {
    return navigateBrowserTabForChat(this, input?.tabId, input?.url);
  }

  setBrowserTabTitle(input) {
    return setBrowserTabTitleForChat(this, input?.tabId, input?.title);
  }

  snapshot() {
    // Electron serializes the snapshot on IPC delivery; main never mutates the returned view.
    const active = this.activeRecord();
    const activeAgent = activeAgentRecord(this);
    const run = this.runOf(active);
    const resuming = this.resumePendingFor(active);
    return {
      current: this.current,
      workflowLibrary: this.store?.library?.list(this.currentProjectId) ?? [],
      workflows: this.store?.workflowSummaries() ?? {},
      activeAgent,
      selectedAgentId: activeAgent?.id ?? null,
      agents: agentsForRoot(this, this.current.id).map((agent) => agentSummary(this, agent)),
      summaryRegenerating: this.threadUpdates.has(this.current.id),
      projects: this.projects,
      drafts: projectDraftsForSnapshot(this),
      currentProjectId: this.currentProjectId,
      workspace: { ...workspaceSnapshot(this), browser: browserSnapshot(this), layout: layoutSnapshot(this) },
      models: this.models,
      providers: this.providers,
      newThreadDefault: this.newThreadDefault,
      version: this.version,
      permissions: PERMISSION_LEVELS,
      connection: this.connection,
      error: this.error,
      storageError: this.storageError,
      storageRecoverable: Boolean(this.readOnlyRecords),
      busy: Boolean(run || resuming),
      resuming: Boolean(resuming || run?.resume),
      canSteer: this.steerable(),
      followUpBehavior: this.followUpBehavior,
      agentPoke: { enabled: this.agentPokeEnabled, autoStart: this.agentPokeAutoStart },
      compaction: this.compactionOf(active),
      backgroundCompaction: {
        enabled: this.backgroundCompactionEnabled,
        supported: this.providers.some((provider) => provider.capabilities?.backgroundCompaction === true),
      },
      history: this.records.map((record) => {
        const { id, projectId, title, updated, created, directory } = record;
        const run = this.runs.get(id);
        const resuming = Boolean(this.pendingResumes?.has(id));
        const turn = run?.turn;
        let agentBusy = false;
        const agentStarts = [];
        for (const agent of this.agents ?? []) {
          if (agent.parentId !== id) continue;
          const agentRun = this.runs.get(agent.id);
          const agentResuming = Boolean(this.pendingResumes?.has(agent.id));
          const latest = agent.turns?.at(-1);
          if (!agentRun && !agentResuming && latest?.status !== 'running') continue;
          agentBusy = true;
          if (agentRun) {
            const agentTurn = agentRun.turn;
            const start = agentTurn
              ? agentRun.resume
                ? (agentTurn.items?.at(-1)?.created ?? agentTurn.created)
                : agentTurn.created
              : agentRun.startedAt;
            if (Number.isFinite(start)) agentStarts.push(start);
          } else if (agentResuming) {
            const start = agent.turns?.at(-1)?.created ?? agent.updated ?? null;
            if (Number.isFinite(start)) agentStarts.push(start);
          } else {
            const start = latest.created ?? agent.updated ?? null;
            if (Number.isFinite(start)) agentStarts.push(start);
          }
        }
        let workingSince = null;
        if (run) {
          workingSince = turn
            ? run.resume
              ? (turn.items?.at(-1)?.created ?? turn.created)
              : turn.created
            : run.startedAt;
        } else if (resuming) {
          workingSince = record.turns?.at(-1)?.created ?? updated ?? null;
        } else if (agentBusy) {
          workingSince = agentStarts.length ? Math.min(...agentStarts) : null;
        }
        return {
          id,
          projectId,
          title,
          created: created ?? updated ?? 0,
          updated,
          directory,
          busy: Boolean(run || resuming || agentBusy),
          workingSince: workingSince ?? null,
          summaryRegenerating: this.threadUpdates?.has(id) ?? false,
        };
      }),
    };
  }

  emit() {
    this.publish(this.snapshot());
  }

  persist(action) {
    if (!this.store || this.readOnlyRecords) return;
    try {
      action(this.store);
      this.storageError = undefined;
    } catch {
      this.storageError = 'Could not save chat history to disk.';
    }
  }

  saveWorkflowThread(record) {
    this.store.saveChat(record);
    if (!this.records.includes(record)) this.records = [record, ...this.records];
    forgetProjectDraft(this, record.id);
    if (this.current?.id === record.id) this.store.setCurrent(record.id);
  }

  persistChat(chat = this.current) {
    if (isProjectDraft(this, chat.id)) return;
    this.persist((store) => store.saveChat(chat));
  }

  media(id) {
    if (!this.store || typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) {
      throw new Error('Attachment is unavailable.');
    }
    const media = this.store.loadMedia(id);
    if (!media) throw new Error('Attachment is unavailable.');
    return { id: media.id, name: media.name, mime: media.mime, bytes: media.bytes };
  }

  persistTurn(chat, turn, media) {
    this.invalidateChangeStats(chat);
    this.persist((store) => store.saveTurn(chat.id, turn, chat.turns.indexOf(turn), media));
  }

  persistItem(turn, item, record = null) {
    if (record && item?.kind === 'tool') this.invalidateChangeStats(record);
    this.persist((store) => store.saveItem(turn.id, item, turn.items.indexOf(item)));
  }

  invalidateChangeStats(record) {
    if (record) this.changeStatsCache?.delete(record);
  }

  recordChangeStats(record) {
    if (!record) return { paths: new Set(), additions: 0, deletions: 0 };
    const cached = this.changeStatsCache?.get(record);
    if (cached) return cached;
    const stats = collectSessionChangeStats(record);
    this.changeStatsCache?.set(record, stats);
    return stats;
  }

  workspaceChanges(record) {
    if (!record) return { files: 0, additions: 0, deletions: 0 };
    return combineSessionChangeStats([
      this.recordChangeStats(record),
      ...agentsForRoot(this, record.id).map((agent) => this.recordChangeStats(agent)),
    ]);
  }

  focusWorkspacePane(paneId) {
    return focusWorkspacePaneController(this, paneId);
  }

  openWorkspaceThread(threadId) {
    return openWorkspaceThreadController(this, threadId);
  }

  splitWorkspacePane(paneId, direction) {
    return splitWorkspacePaneController(this, paneId, direction);
  }

  setWorkspacePaneSelection(paneId, selection) {
    return setWorkspacePaneSelectionController(this, paneId, selection);
  }

  newThreadPane() {
    return newThreadPaneController(this);
  }

  resetWorkspacePane(paneId) {
    return resetWorkspacePaneController(this, paneId);
  }

  closeWorkspacePane(paneId) {
    return closeWorkspacePaneController(this, paneId);
  }

  resizeWorkspaceSplit(splitId, ratio) {
    return resizeWorkspaceSplitController(this, splitId, ratio);
  }

  sendNewThread(input) {
    return sendNewThreadController(this, input);
  }

  pruneThreadFromLayouts(threadId) {
    return pruneThreadFromLayoutsController(this, threadId);
  }

  workspaceChangeDetails(recordId) {
    if (typeof recordId !== 'string' || !recordId) throw new Error('Thread not found.');
    const candidates = [...(this.records ?? []), this.current, ...(this.projectDrafts?.values?.() ?? [])].filter(
      Boolean,
    );
    const record = candidates.find((item) => item.id === recordId && !item.parentId);
    if (!record) throw new Error('Thread not found.');
    const sources = [
      { id: record.id, title: 'Main thread', kind: 'thread', record },
      ...agentsForRoot(this, record.id).map((agent) => ({
        id: agent.id,
        title: agent.title || 'Agent',
        kind: 'agent',
        record: agent,
      })),
    ];
    return {
      threadId: record.id,
      title: record.title || 'Untitled thread',
      ...summarizeNodeChanges(sources),
    };
  }

  async recoverStorage() {
    if (!this.readOnlyRecords) return;
    if (this.hasActiveRuns()) throw new Error('Stop the running turn before recovering chat history.');
    this.store?.close();
    this.store = undefined;
    if (!this.storageMoved) {
      const suffix = '.corrupt-' + Date.now();
      const failure = this.storageFailure ?? 'db';
      const candidates =
        failure === 'legacy'
          ? [join(dirname(this.path), 'chats.json')]
          : [this.path, this.path + '-wal', this.path + '-shm'];
      const targets = candidates.filter((target) => existsSync(target));
      if (!targets.length) {
        this.storageError = 'Could not move the unreadable chat file aside.';
        this.emit();
        throw new Error(this.storageError);
      }
      const moved = [];
      try {
        for (const target of targets) {
          const backup = target + suffix;
          renameSync(target, backup);
          moved.push([target, backup]);
        }
        this.storageMoved = true;
      } catch {
        let rolledBack = true;
        for (const [target, backup] of moved.reverse()) {
          try {
            renameSync(backup, target);
          } catch {
            rolledBack = false;
          }
        }
        if (!rolledBack) this.storageMoved = true;
        this.storageError = 'Could not move the unreadable chat file aside.';
        this.emit();
        throw new Error(this.storageError);
      }
    }
    try {
      this.store = new Store(this.path);
    } catch {
      this.storageError = 'Chat records could not be opened. The original file was preserved.';
      this.emit();
      throw new Error(this.storageError);
    }
    this.storageMoved = false;
    this.storageError = undefined;
    this.storageFailure = undefined;
    this.readOnlyRecords = false;
    const data = this.store.load();
    this.compactions.clear();
    this.draining.clear();
    this.selectedAgentId = null;
    this.queueEdit = null;
    this.pendingResumes.clear();
    this.pendingAgentInjections.clear();
    this.clearIdleSummaries();
    this.threadUpdates.clear();
    this.summaryAutoAttempts.clear();
    this.changeStatsCache = new WeakMap();
    this.browserStates.clear();
    this.workspaceLayouts.clear();
    hydrateLoaded(this, data);
    for (const chat of [...this.records, ...this.agents]) {
      chat.queue ??= [];
      chat.queueHeld = Boolean(chat.queueHeld);
      if (chat.permission) chat.permission = permissionLevel(chat.permission);
      this.normalizeProviderThreads(chat);
      for (const turn of chat.turns) {
        if (turn.resumeAttempts === undefined) turn.resumeAttempts = 0;
      }
    }
    this.normalizeProviderThreads(this.current);
    this.persist((store) => store.writeMeta('background_compaction', this.backgroundCompactionEnabled ? 'on' : 'off'));
    this.emit();
  }

  close() {
    this.closing = true;
    this.queueEdit = null;
    this.pendingResumes.clear();
    for (const run of [...this.runs.values()]) {
      if (run.kind === 'compaction') this.finishCompaction(run, 'stopped');
      else run.events?.close();
    }
    this.runs.clear();
    this.compactions.clear();
    this.threadUpdates.clear();
    this.draining.clear();
    this.pendingAgentInjections.clear();
    this.agentCompletionTurns.clear();
    this.deferredAgentCompletions.clear();
    this.clearIdleSummaries();
    this.summaryAutoAttempts.clear();
    this.changeStatsCache = new WeakMap();
    this.browserStates.clear();
    this.workspaceLayouts.clear();
    this.store?.close();
    this.store = undefined;
  }

  async refresh() {
    const directory = this.current.directory;
    const ticket = (this.catalogTicket = Symbol());
    this.connection = 'connecting';
    this.error = undefined;
    this.emit();
    try {
      const catalog = await this.registry.catalog({ directory, disabledInstanceIds: this.disabledProviderInstances });
      if (ticket !== this.catalogTicket) return;
      this.models = catalog.models ?? [];
      this.providers = catalog.providers ?? [];
      this.version = this.providers.find((provider) => provider.status === 'ready')?.version ?? null;
      const enabledProviders = this.providers.filter((provider) => provider.enabled !== false);
      const allFailed =
        enabledProviders.length > 0 && enabledProviders.every((provider) => provider.status === 'error');
      this.connection = allFailed ? 'offline' : 'ready';
      this.error = allFailed ? enabledProviders[0].error : undefined;
    } catch (error) {
      if (ticket !== this.catalogTicket) return;
      this.connection = 'offline';
      this.error = error.message;
    }
    this.emit();
    if (this.connection === 'ready') {
      for (const record of pendingResumeRecords(this)) void this.resumeInterruptedTurn(record);
      for (const record of new Set([this.current, ...this.records, ...this.agents])) {
        this.scheduleDrain(record);
      }
      const roots = new Map();
      for (const record of [this.current, ...this.records]) if (record) roots.set(record.id, record);
      for (const root of roots.values()) this.flushAgentInjections(root);
      this.flushDeferredAgentCompletions();
    }
  }

  flushDeferredAgentCompletions() {
    if (!this.deferredAgentCompletions?.size) return;
    for (const [agentId, status] of [...this.deferredAgentCompletions]) {
      const agent = (this.agents ?? []).find((entry) => entry.id === agentId);
      if (!agent || agent.origin !== 'mcp') {
        this.deferredAgentCompletions.delete(agentId);
        continue;
      }
      if (queueAgentCompletion(this, agent, status)) this.deferredAgentCompletions.delete(agentId);
    }
  }

  setBackgroundCompaction(enabled) {
    if (typeof enabled !== 'boolean') throw new Error('Choose a valid background compaction setting.');
    if (!this.providers.some((provider) => provider.capabilities?.backgroundCompaction === true)) {
      throw new Error('Background compaction is not supported by any provider.');
    }
    if (!this.store || this.readOnlyRecords) throw new Error('Could not save the background compaction setting.');
    this.store.writeMeta('background_compaction', enabled ? 'on' : 'off');
    this.backgroundCompactionEnabled = enabled;
    this.registry.configureBackgroundCompaction?.(enabled);
    this.emit();
  }

  listProjects() {
    return listProjects(this);
  }

  createProject(input) {
    return createProject(this, input);
  }

  deleteProject(id, options) {
    return deleteProject(this, id, options);
  }

  openProject(id) {
    openProject(this, id);
  }

  newChat(projectId = this.currentProjectId) {
    newChat(this, projectId);
  }

  open(id, directory) {
    openChat(this, id, directory);
  }

  remove(id) {
    removeChat(this, id);
  }

  rename(id, title) {
    const chat = this.records.find((record) => record.id === id);
    if (!chat) throw new Error('Chat is unavailable.');
    const clean = String(title ?? '')
      .trim()
      .replace(/\s+/g, ' ');
    if (!clean || clean.length > 80) throw new Error('Name the chat in under 80 characters.');
    chat.title = clean;
    chat.titleSource = 'manual';
    const updating = this.threadUpdates.get(chat.id);
    if (updating) updating.preserveTitle = true;
    this.persistChat();
    this.emit();
  }

  isProviderDisabled(selection) {
    return Boolean(selection && this.disabledProviderInstances.has(selectionInstanceId(selection)));
  }

  assertProviderEnabled(selection) {
    if (this.isProviderDisabled(selection)) {
      throw new Error('Enable this provider in Settings or choose another model.');
    }
  }

  async setProviderEnabled({ instanceId, enabled } = {}) {
    const instances = this.registry.list?.() ?? [];
    if (typeof enabled !== 'boolean' || !instances.some((provider) => provider.instanceId === instanceId)) {
      throw new Error('Choose a valid provider setting.');
    }
    if (enabled === !this.disabledProviderInstances.has(instanceId)) return;
    if (!enabled && (this.hasActiveRuns() || this.threadUpdates.size || this.registry.activeForks)) {
      throw new Error('Wait for active provider work to finish before disabling a provider.');
    }
    if (!this.store || this.readOnlyRecords) throw new Error('Settings storage is unavailable.');
    const disabled = new Set(this.disabledProviderInstances);
    if (enabled) disabled.delete(instanceId);
    else disabled.add(instanceId);

    this.store.writeMeta('disabled_provider_instances', JSON.stringify([...disabled]));
    this.disabledProviderInstances = disabled;
    this.models = this.models.filter((model) => !this.isProviderDisabled(model));
    this.providers = instances.map((instance) => {
      const previous = this.providers.find((provider) => provider.instanceId === instance.instanceId);
      if (disabled.has(instance.instanceId)) {
        return { ...instance, enabled: false, status: 'disabled', error: null, version: null, models: [] };
      }
      return { ...instance, ...(previous?.enabled !== false ? previous : undefined), enabled: true };
    });
    await this.refresh();
  }

  resolveModel(input) {
    if (input?.instanceId) this.assertProviderEnabled(input);
    const requestedInstance = typeof input?.instanceId === 'string' ? input.instanceId : null;
    const entry = this.models.find(
      (model) =>
        model.id === input?.id &&
        model.providerID === input?.providerID &&
        (!requestedInstance || selectionInstanceId(model) === requestedInstance),
    );
    if (!entry) {
      this.assertProviderEnabled(input);
      throw new Error('Choose an available model.');
    }
    this.assertProviderEnabled(entry);
    if (input.variant && !entry.variants.includes(input.variant)) throw new Error('This effort is unavailable.');
    return {
      entry,
      selection: {
        instanceId: entry.instanceId ?? selectionInstanceId(input),
        providerID: entry.providerID,
        id: entry.id,
        ...(input.variant ? { variant: input.variant } : {}),
      },
    };
  }

  pick(selection, chatId) {
    const target = chatId ? this.targetRecord(chatId) : this.activeRecord();
    if (this.workflow.locked(target.id) || this.runOf(target) || this.resumePendingFor(target)) {
      throw new Error('Stop the running turn before changing models.');
    }
    target.selection = this.resolveModel(selection).selection;
    this.persistChat(target);
    this.emit();
  }

  async setPermission(level, chatId) {
    const target = chatId ? this.targetRecord(chatId) : this.activeRecord();
    if (this.resumePendingFor(target)) throw new Error('Stop the running turn before changing permissions.');
    if (this.workflow.locked(target.id)) throw new Error('Stop the workflow before changing permissions.');
    const normalized = normalizePermissionLevel(level);
    target.permission = normalized;
    hydrateProviderThreads(target);
    const thread = activeProviderThread(target);
    if (thread) thread.permission = normalized;
    this.error = undefined;
    this.persistChat(target);
    this.emit();
  }

  setNewThreadDefault(value) {
    let preference = null;
    if (value !== null) {
      const model = validNewThreadDefault(value) && this.models.find((entry) => modelKey(entry) === modelKey(value));
      if (!model || (value.variant && !model.variants?.includes(value.variant))) {
        throw new Error('Choose an available model and reasoning effort.');
      }
      const { instanceId, providerID, id, variant } = value;
      preference = { instanceId, providerID, id, variant };
    }
    if (!this.store || this.readOnlyRecords) throw new Error('Settings storage is unavailable.');
    this.store.writeMeta('new_thread_default', JSON.stringify(preference));
    this.newThreadDefault = preference;
    this.emit();
  }

  setFollowUpBehavior(value) {
    if (value !== 'steer' && value !== 'queue') throw new Error('Choose a valid follow-up behavior.');
    this.followUpBehavior = value;
    this.persist((store) => store.writeMeta('follow_up_behavior', value));
    this.emit();
  }

  setAgentPoke(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('Invalid Agent Poke setting.');
    }
    if ('enabled' in input && typeof input.enabled !== 'boolean') throw new Error('Invalid Agent Poke setting.');
    if ('autoStart' in input && typeof input.autoStart !== 'boolean') throw new Error('Invalid Agent Poke setting.');
    const previousAutoStart = this.agentPokeAutoStart;
    const nextEnabled = 'enabled' in input ? input.enabled : this.agentPokeEnabled;
    const requestedAutoStart = 'autoStart' in input ? input.autoStart : this.agentPokeAutoStart;
    const nextAutoStart = nextEnabled ? requestedAutoStart : false;
    const enabledChanged = nextEnabled !== this.agentPokeEnabled;
    const autoStartChanged = nextAutoStart !== this.agentPokeAutoStart;
    this.agentPokeEnabled = nextEnabled;
    this.agentPokeAutoStart = nextAutoStart;
    if (enabledChanged) this.persist((store) => store.writeMeta('agent_poke', nextEnabled ? 'on' : 'off'));
    if (autoStartChanged) {
      this.persist((store) => store.writeMeta('agent_poke_auto_start', nextAutoStart ? 'on' : 'off'));
    }
    if (!nextEnabled || (nextAutoStart && !previousAutoStart)) {
      for (const agent of this.agents ?? []) agent.pokeUnseen = false;
    }
    if ((!nextEnabled || !nextAutoStart) && this.pendingAgentInjections) {
      for (const [rootId, queue] of [...this.pendingAgentInjections]) {
        const kept = queue.filter((entry) => {
          if (entry.kind !== 'poke') return true;
          if (nextEnabled && !nextAutoStart) {
            const agent = (this.agents ?? []).find((item) => item.id === entry.agentId);
            if (agent && this.selectedAgentId !== agent.id) agent.pokeUnseen = true;
          }
          return false;
        });
        if (kept.length) this.pendingAgentInjections.set(rootId, kept);
        else this.pendingAgentInjections.delete(rootId);
      }
    }
    this.emit();
  }

  resolveMessage({ text, attachments = [], model }) {
    const { entry, selection } = this.resolveModel(model);
    const prompt = String(text ?? '').trim();
    if (prompt.length > 64_000) throw new Error('Keep the message under 64,000 characters.');
    const { files, names, context, media } = prepareAttachments(attachments, entry.images);
    if (!prompt && !names.length) throw new Error('Enter a message or attach a file.');
    const normalized = names.map((name, index) => ({
      name,
      bytes: Uint8Array.from(attachments[index].bytes),
    }));
    return { entry, selection, prompt, files, names, context, media, attachments: normalized };
  }

  persistQueue(chatRecord = this.activeRecord()) {
    persistQueue(this, chatRecord);
  }

  beginQueuedEdit(id, chatId) {
    return beginQueuedEdit(this, id, chatId);
  }

  cancelQueuedEdit(chatId) {
    cancelQueuedEdit(this, chatId);
  }

  removeQueued(id, chatId) {
    removeQueued(this, id, chatId);
  }

  editQueued(id, input, chatId) {
    return editQueued(this, id, input, chatId);
  }

  reorderQueued(id, beforeId, chatId) {
    reorderQueued(this, id, beforeId, chatId);
  }

  scheduleDrain(chatRecord = this.activeRecord()) {
    scheduleDrain(this, chatRecord);
  }

  async drainQueue(chatRecord = this.activeRecord()) {
    return drainQueue(this, chatRecord);
  }

  async sendQueuedNow(id, chatId) {
    return sendQueuedNow(this, id, chatId);
  }

  async steerMessage(run, prepared, options) {
    return steerMessage(this, run, prepared, options);
  }

  async send(input) {
    return sendMessage(this, input);
  }

  async startTurn(
    {
      entry,
      selection,
      prompt,
      files,
      names,
      context,
      media = [],
      handoff,
      injection,
      workflowPrompt,
      workflowTurnId,
      requireWorkflowMcp,
      asyncAnswer,
    },
    chat = this.activeRecord(),
  ) {
    if (this.closing) throw new Error('GolemCode is closing.');
    if (this.workflow.locked(chat.parentId ?? chat.id) && !this.workflow.authorizedTurn(chat.id, workflowTurnId)) {
      throw new Error('Wait for the workflow to finish.');
    }
    this.assertProviderEnabled(selection);
    const wasHeld = chat.queueHeld;
    if (chat.queueHeld && !workflowTurnId && !asyncAnswer) {
      chat.queueHeld = false;
      this.persistChat(chat);
    }
    const { providerThread, switched } = asyncAnswer
      ? { providerThread: asyncAnswer.providerThread, switched: false }
      : selectProviderThreadForTurn(chat, selection, chat.directory);
    const permission = permissionLevel(chat.permission ?? 'full-access');
    if (!asyncAnswer) {
      providerThread.selection = selection;
      providerThread.permission = permission;
      providerThread.updated = Date.now();
    }
    const providerHandoff = switched ? buildProviderHandoff(chat) : null;
    this.persistChat(chat);
    const turn = {
      id: workflowTurnId ?? randomUUID(),
      text: prompt,
      attachments: names,
      ...(media.length ? { images: media.map(({ id, name, mime }) => ({ id, name, mime })) } : {}),
      items: injection
        ? [
            {
              id: 'agent-poke:' + randomUUID(),
              kind: 'agent-poke',
              agentId: injection.agentId,
              title: injection.title,
              summary: typeof injection.summary === 'string' ? injection.summary : '',
              status: 'completed',
              created: Date.now(),
            },
          ]
        : [],
      status: 'running',
      model: entry.name,
      created: Date.now(),
      providerThreadId: providerThread.id,
    };
    if (chat.parentId) chat.pokeUnseen = false;
    const run = {
      kind: 'prompt',
      chat,
      turn,
      workflowTurnId,
      workflowFinalTextId: null,
      pendingProviderEvents: [],
      seen: new Set(),
      steers: new Map(),
      dispatched: false,
      accepted: false,
      promptMessageId: null,
      providerThread,
      providerHandoff,
      providerCapabilities: this.providerCapabilities(selection),
    };
    this.setCompaction(chat, undefined);
    this.cancelIdleSummary(chat.parentId ?? chat.id);
    this.runs.set(chat.id, run);
    this.emit();

    try {
      this.error = undefined;
      const instanceId = providerThread.instanceId;
      run.events = await this.registry.connectEvents(instanceId, {
        onEvent: (event) => this.event(run, event),
        onLost: (error) => {
          run.lost = error;
          if (run.accepted) void this.recover(run);
        },
      });
      let nativeThreadId = providerThread.nativeThreadId ?? null;
      const mcpServer = run.providerCapabilities?.mcp === true ? await this.ensureMcp(chat) : undefined;
      if (requireWorkflowMcp && !mcpServer) throw new Error('Workflow authoring tools could not be registered.');
      if (run.lost) throw run.lost;
      if (run.cancelled) throw new Error('Send stopped.');
      const openNative = async () => {
        const opened = await this.registry.openThread({
          instanceId,
          threadId: chat.id,
          nativeThreadId: null,
          directory: chat.directory,
          selection,
          permission,
          ...(mcpServer ? { mcpServer } : {}),
        });
        if (typeof opened?.nativeThreadId !== 'string' || !opened.nativeThreadId) {
          throw new Error('The provider did not open a session.');
        }
        nativeThreadId = opened.nativeThreadId;
        setProviderThreadNative(chat, providerThread, nativeThreadId);
        this.persistChat(chat);
      };
      if (asyncAnswer && nativeThreadId !== asyncAnswer.nativeThreadId) {
        throw new Error('The original Codex thread is unavailable.');
      }
      if (!nativeThreadId) await openNative();
      if (run.lost) throw run.lost;
      if (run.cancelled) throw new Error('Send stopped.');
      const userText = withRuntimeInstructions(
        [handoff, providerHandoff, workflowPrompt ?? prompt, context].filter(Boolean).join('\n\n') ||
          'See attached image.',
      );
      const runStart = async () => {
        if (run.lost) throw run.lost;
        if (run.cancelled) throw new Error('Send stopped.');
        if (asyncAnswer) {
          asyncAnswer.markDispatched();
          this.emit();
        }
        run.dispatched = true;
        return await this.registry.startTurn({
          instanceId,
          threadId: chat.id,
          nativeThreadId,
          directory: chat.directory,
          selection,
          permission,
          message: { id: turn.id, text: userText, files },
          ...(asyncAnswer ? { requireIdleThread: true } : {}),
          ...(mcpServer ? { mcpServer } : {}),
        });
      };
      let admitted;
      let retried = false;
      try {
        admitted = await runStart();
      } catch (error) {
        if (
          !asyncAnswer &&
          (isProviderError(error, PROVIDER_ERROR_CODES.NOT_FOUND) || error?.status === 404) &&
          !retried
        ) {
          retried = true;
          await openNative();
          admitted = await runStart();
        } else {
          throw error;
        }
      }
      run.promptMessageId = admitted?.messageId ?? null;
      run.accepted = true;
      chat.turns.push(turn);
      if (!asyncAnswer) chat.selection = selection;
      if (chat.turns.length === 1 && !injection) {
        chat.title = (prompt || names[0]).replace(/\s+/g, ' ').slice(0, 58);
      }
      chat.updated = Date.now();
      if (!chat.parentId) {
        if (!this.records.includes(chat)) this.records = [chat, ...this.records];
        forgetProjectDraft(this, chat.id);
        if (this.current?.id === chat.id) this.persist((store) => store.setCurrent(chat.id));
      } else {
        const parent = this.records.find((record) => record.id === chat.parentId);
        if (parent) {
          parent.updated = chat.updated;
          this.persistChat(parent);
        }
      }
      this.persistChat(chat);
      this.persistTurn(chat, turn, media);
      this.flushProviderEvents(run);
      if (run.result) this.finish(run, ...run.result);
      else if (run.lost) void this.recover(run);
      else if (run.cancelled) void this.stopRecord(chat).catch(() => {});
      this.emit();
      return { sent: true };
    } catch (error) {
      run.events?.close();
      if (this.runs.get(chat.id) === run) this.runs.delete(chat.id);
      if (wasHeld && !chat.queueHeld) {
        chat.queueHeld = true;
        this.persistChat(chat);
      }
      this.emit();
      if (workflowTurnId && !this.workflow.locked(chat.id)) this.workflow.release(chat);
      throw error;
    }
  }

  async recover(run) {
    const providerThread = run.providerThread;
    try {
      await this.registry.stop({
        instanceId: providerThread?.instanceId ?? selectionInstanceId(run.chat.selection),
        threadId: run.chat.id,
        nativeThreadId: providerThread?.nativeThreadId ?? run.chat.session,
      });
    } catch {
      /* A lost process may already be gone. */
    }
    this.finish(run, 'failed', 'The provider event stream disconnected. Review the partial reply and try again.');
  }

  async compact(model, chatId) {
    return compact(this, model, chatId);
  }

  summaryRootRecord(chatId) {
    const persisted = this.records.find((record) => record.id === chatId);
    if (persisted) return persisted;
    if (this.current?.id === chatId && !this.current.parentId) return this.current;
    return null;
  }

  cancelIdleSummary(recordId) {
    if (!this.summaryIdleTimers || !recordId) return;
    const timer = this.summaryIdleTimers.get(recordId);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.summaryIdleTimers.delete(recordId);
  }

  clearIdleSummaries() {
    if (!this.summaryIdleTimers) return;
    for (const recordId of [...this.summaryIdleTimers.keys()]) this.cancelIdleSummary(recordId);
  }

  summaryTreeBusy(record) {
    if (!record) return true;
    if (this.runs?.has(record.id) || this.resumePendingFor(record)) return true;
    return agentsForRoot(this, record.id).some((agent) => this.runs?.has(agent.id) || this.resumePendingFor(agent));
  }

  scheduleIdleSummary(record) {
    if (this.closing || !record || record.parentId) return;
    this.cancelIdleSummary(record.id);
    if (!hasCompletedSummaryContext(record)) return;
    if (this.summaryTreeBusy(record)) return;
    const timer = setTimeout(() => {
      if (this.summaryIdleTimers?.get(record.id) !== timer) return;
      this.summaryIdleTimers.delete(record.id);
      this.runIdleSummary(record.id);
    }, SUMMARY_IDLE_DELAY_MS);
    timer?.unref?.();
    this.summaryIdleTimers.set(record.id, timer);
  }

  runIdleSummary(recordId) {
    if (this.closing) return;
    const record = this.summaryRootRecord(recordId);
    if (!record) return;
    if (!hasCompletedSummaryContext(record) || this.summaryTreeBusy(record)) return;
    const existing = this.threadUpdates.get(record.id);
    if (existing) {
      existing.pending = true;
      return;
    }
    this.requestThreadSummaryUpdate(record.id, { automatic: true });
  }

  summaryAgents(record) {
    return agentsForRoot(this, record.id).map((agent) => ({
      id: agent.id,
      title: agent.title,
      status: agentStatus(this, agent),
      busy: Boolean(this.runs.has(agent.id) || this.resumePendingFor(agent)),
    }));
  }

  beginThreadSummaryUpdate(chatId, { automatic = false } = {}) {
    const record = this.summaryRootRecord(chatId);
    const currentTitle = record?.title ?? '';
    const currentSummary = typeof record?.summary === 'string' ? record.summary : '';
    if (this.closing) {
      return { outcome: { status: 'skipped', title: currentTitle, summary: currentSummary }, done: null };
    }
    if (!record) {
      return { outcome: { status: 'failed', title: '', summary: '', message: 'Chat is unavailable.' }, done: null };
    }
    if (automatic && ((record.turns?.length ?? 0) < 1 || !hasCompletedSummaryContext(record))) {
      return { outcome: { status: 'skipped', title: currentTitle, summary: currentSummary }, done: null };
    }
    const agents = this.summaryAgents(record);
    if (!hasSessionSummaryContext(record, { agents })) {
      if (automatic) {
        return { outcome: { status: 'skipped', title: currentTitle, summary: currentSummary }, done: null };
      }
      return {
        outcome: {
          status: 'failed',
          title: currentTitle,
          summary: currentSummary,
          message: 'This thread needs some conversation before it can be updated.',
        },
        done: null,
      };
    }
    const existing = this.threadUpdates.get(record.id);
    if (existing) {
      return {
        outcome: {
          status: 'busy',
          title: currentTitle,
          summary: currentSummary,
          requestId: existing.requestId,
        },
        done: null,
      };
    }
    let selection;
    try {
      if (!record.selection) throw new Error('missing selection');
      ({ selection } = this.resolveModel(record.selection));
    } catch {
      return {
        outcome: {
          status: 'failed',
          title: currentTitle,
          summary: currentSummary,
          message: 'The model used by this thread is no longer available.',
        },
        done: null,
      };
    }
    if (this.providerCapabilities(selection).textGeneration === false) {
      return {
        outcome: {
          status: 'failed',
          title: currentTitle,
          summary: currentSummary,
          message: 'This provider cannot summarize this thread.',
        },
        done: null,
      };
    }
    if (!automatic) this.cancelIdleSummary(record.id);
    const requestId = randomUUID();
    const status = this.runs.has(record.id) || this.resumePendingFor(record) ? 'running' : undefined;
    const prompt = buildThreadUpdatePrompt(record, { agents, status });
    const entry = { requestId, pending: false, preserveTitle: false, done: null };
    this.threadUpdates.set(record.id, entry);
    this.emit();
    const done = Promise.resolve().then(() =>
      this.runThreadSummaryUpdate(record, requestId, prompt, selection, { automatic }),
    );
    entry.done = done;
    return {
      outcome: { status: 'started', title: currentTitle, summary: currentSummary, requestId },
      done,
    };
  }

  requestThreadSummaryUpdate(chatId, { automatic = false } = {}) {
    const { outcome, done } = this.beginThreadSummaryUpdate(chatId, { automatic });
    if (done) void done.catch(() => {});
    return outcome;
  }

  async updateThreadSummary(chatId, { automatic = false } = {}) {
    const { outcome, done } = this.beginThreadSummaryUpdate(chatId, { automatic });
    if (!done) return outcome;
    return await done;
  }

  async runThreadSummaryUpdate(record, requestId, prompt, selection, { automatic = false } = {}) {
    let result;
    try {
      const raw = await this.registry.generateText({
        selection,
        directory: record.directory,
        prompt,
      });
      const live = this.summaryRootRecord(record.id);
      const entry = this.threadUpdates.get(record.id);
      if (this.closing || !live || entry?.requestId !== requestId) {
        result = { status: 'skipped', title: live?.title ?? '', summary: live?.summary ?? '' };
      } else {
        const parsed = parseThreadUpdate(raw);
        if (!parsed) {
          result = {
            status: 'failed',
            title: live.title ?? '',
            summary: live.summary ?? '',
            requestId,
            message: 'Could not update the thread summary from the model response.',
          };
        } else {
          const previousTitle = live.title ?? '';
          const previousSummary = live.summary ?? '';
          const keepTitle = entry.preserveTitle || (automatic && live.titleSource === 'manual');
          const nextTitle = keepTitle ? live.title : parsed.title;
          live.title = nextTitle;
          if (!keepTitle) live.titleSource = 'generated';
          live.summary = parsed.summary;
          live.summaryUpdated = Date.now();
          this.persistChat(live);
          this.emit();
          const changed = nextTitle !== previousTitle || parsed.summary !== previousSummary;
          result = {
            status: changed ? 'updated' : 'unchanged',
            title: live.title,
            summary: live.summary,
            requestId,
          };
        }
      }
    } catch (error) {
      const live = this.summaryRootRecord(record.id);
      const entry = this.threadUpdates.get(record.id);
      if (this.closing || !live || entry?.requestId !== requestId) {
        result = { status: 'skipped', title: live?.title ?? '', summary: live?.summary ?? '' };
      } else {
        result = {
          status: 'failed',
          title: live?.title ?? record.title,
          summary: live?.summary ?? '',
          requestId,
          message: String(error?.message || 'Could not update the thread summary.').slice(0, 300),
        };
      }
    } finally {
      const entry = this.threadUpdates.get(record.id);
      let pending = false;
      if (entry?.requestId === requestId) {
        pending = Boolean(entry.pending);
        this.threadUpdates.delete(record.id);
      }
      if (!this.closing) this.emit();
      if (pending && !this.closing) {
        const live = this.summaryRootRecord(record.id);
        if (live) this.scheduleIdleSummary(live);
      }
    }
    return result;
  }

  maybeAutoSummarize(record) {
    if (this.closing || !record || record.parentId) return;
    const turns = record.turns ?? [];
    if (turns.length < 1) return;
    const latest = turns.at(-1);
    if (!latest || latest.status !== 'completed') return;
    if (!hasCompletedSummaryContext(record)) return;
    const hasSummary = typeof record.summary === 'string' && record.summary.trim().length > 0;
    if (!hasSummary) {
      if (this.summaryAutoAttempts.has(latest.id)) return;
      this.summaryAutoAttempts.add(latest.id);
    }
    const existing = this.threadUpdates.get(record.id);
    if (existing) {
      existing.pending = true;
      return;
    }
    if (hasSummary) {
      this.scheduleIdleSummary(record);
      return;
    }
    this.requestThreadSummaryUpdate(record.id, { automatic: true });
  }

  onCompactionEvent(run, event) {
    onCompactionEvent(this, run, event);
  }

  finishCompaction(run, status, message) {
    finishCompaction(this, run, status, message);
  }

  finish(run, status, error) {
    if (this.runs.get(run.chat.id) !== run) return;
    if (!run.accepted) {
      run.result = [status, error];
      return;
    }
    run.events?.close();
    run.turn.status = status;
    run.turn.finished = Date.now();
    run.turn.error = error;
    const pendingSteers = [];
    for (const item of run.turn.items) {
      if (item.kind === 'steer') {
        if (item.status === 'pending') {
          item.status = 'cancelled';
          pendingSteers.push(item.id.slice('steer:'.length));
        }
        continue;
      }
      if (
        status === 'completed' &&
        item.kind === 'form' &&
        item.answerChannel === 'codex-async' &&
        item.status === 'pending'
      ) {
        continue;
      }
      if (item.status === 'pending' || item.status === 'running') {
        item.status =
          status === 'completed' && (item.kind === 'tool' || item.kind === 'reasoning') ? 'completed' : 'stopped';
      }
      if (item.kind === 'reasoning' && item.finished === undefined) item.finished = run.turn.finished;
    }
    this.runs.delete(run.chat.id);
    if (this.compactionOf(run.chat)?.status === 'running') this.setCompaction(run.chat, undefined);
    this.persistChat(run.chat);
    this.persistTurn(run.chat, run.turn);
    try {
      this.workflow.finish(run, status, error);
    } catch (failure) {
      this.error = failure.message;
    }
    this.emit();
    this.scheduleDrain(run.chat);
    if (run.chat.parentId) {
      if (run.chat.origin === 'mcp') {
        queueAgentCompletion(this, run.chat, status, { suppressed: Boolean(run.suppressCompletionWake) });
      } else {
        queueAgentPoke(this, run.chat, status);
      }
      const root = this.summaryRootRecord(run.chat.parentId);
      if (root) this.scheduleIdleSummary(root);
    } else {
      this.flushAgentInjections(run.chat);
      if (status === 'completed') this.maybeAutoSummarize(run.chat);
    }
    run.steers.clear();
    const providerThread = run.providerThread;
    if (pendingSteers.length) {
      const instanceId = providerThread?.instanceId ?? selectionInstanceId(run.chat.selection);
      const nativeThreadId = providerThread?.nativeThreadId ?? run.chat.session;
      for (const inboxID of pendingSteers) {
        void Promise.resolve(
          this.registry.cancelSteer({
            instanceId,
            threadId: run.chat.id,
            nativeThreadId,
            steerId: inboxID,
          }),
        ).catch(() => {});
      }
    }
  }

  flushProviderEvents(run) {
    const events = run.pendingProviderEvents;
    delete run.pendingProviderEvents;
    for (const event of events ?? []) this.event(run, event);
  }

  event(run, event) {
    if (!event || event.threadId !== run.chat.id || !run.dispatched || this.runs.get(run.chat.id) !== run) return;
    if (event.providerTurnId) {
      if (run.pendingProviderEvents) {
        run.pendingProviderEvents.push(event);
        return;
      }
      if (run.promptMessageId !== event.providerTurnId) return;
    }
    if (run.workflowTurnId && !this.workflow.acceptEvent(event)) return;
    applyRunEvent(this, run, event);
  }

  async stop(chatId) {
    const record = chatId ? this.targetRecord(chatId) : this.activeRecord();
    if (record && (await this.workflow.stop(record))) return;
    return this.stopRecord(record);
  }

  async stopAgent(id) {
    const agent = this.agentById(id);
    if (!agent) throw new Error('Agent is unavailable.');
    return this.stopRecord(agent);
  }

  async stopRecord(record) {
    if (!record) return;
    if (this.resumePendingFor(record)) {
      const suppressed = Boolean(record.suppressCompletionWake);
      delete record.suppressCompletionWake;
      this.pendingResumes.delete(record.id);
      const turn = record?.turns?.at(-1);
      let stopped = false;
      if (record && turn?.status === 'interrupted') {
        turn.status = 'stopped';
        turn.finished = Date.now();
        delete turn.error;
        this.persistTurn(record, turn);
        stopped = true;
      }
      if (record && record.queue?.length) record.queueHeld = true;
      if (record) this.persistChat(record);
      this.emit();
      if (!record.parentId) this.flushAgentInjections?.(record);
      else if (stopped && record.origin === 'mcp') {
        queueOrDeferAgentCompletion(this, record, 'stopped', { suppressed });
      }
      return;
    }
    const run = this.runs.get(record.id);
    if (!run) return;
    run.cancelled = true;
    if (record.queue?.length) {
      record.queueHeld = true;
      this.persistChat(record);
    }
    if (run.kind === 'compaction' && !run.dispatched) {
      this.finishCompaction(run, 'stopped');
      return;
    }
    if (!run.dispatched) {
      if (run.resume) this.finish(run, 'stopped');
      return;
    }
    if (!run.accepted) return;
    if (run.stopping) return;
    run.stopping = true;
    const providerThread = run.providerThread ?? activeProviderThread(record);
    try {
      await this.registry.stop({
        instanceId: providerThread?.instanceId ?? selectionInstanceId(record.selection),
        threadId: record.id,
        nativeThreadId: providerThread?.nativeThreadId ?? record.session,
      });
    } catch {
      /* Finish locally even if the server cannot be interrupted. */
    }
    if (run.kind === 'compaction') this.finishCompaction(run, 'stopped');
    else this.finish(run, 'stopped');
  }

  selectAgent(id) {
    return selectAgent(this, id);
  }

  removeAgent(id) {
    return removeAgent(this, id);
  }

  async handoffAgent(id) {
    return handoffAgent(this, id);
  }

  flushAgentInjections(rootRecord) {
    return flushAgentInjections(this, rootRecord);
  }

  async spawnAgent(input) {
    return spawnAgent(this, input);
  }

  async spawnAgentForRoot(input = {}) {
    return spawnAgentForRoot(this, input.parentId, input);
  }

  agentStatusForRoot({ parentId, agentId } = {}) {
    return agentStatusForRoot(this, parentId, agentId);
  }

  async cancelAgentForRoot({ parentId, agentId } = {}) {
    return cancelAgentForRoot(this, parentId, agentId);
  }

  removeAgentForRoot({ parentId, agentId } = {}) {
    return removeAgentForRoot(this, parentId, agentId);
  }

  async submitCodexAsyncAnswer(record, turn, form, answer) {
    if (this.runOf(record) || this.resumePendingFor(record) || this.draining.has(record.id)) {
      throw new Error('Wait for the current turn to finish before answering.');
    }
    if (!answer || typeof answer !== 'object' || Array.isArray(answer)) throw new Error('Enter an answer.');
    const questions = new Map(form.questions.map((question) => [question.id, question]));
    const values = Object.entries(answer);
    if (
      !values.length ||
      values.some(([id, value]) => !questions.has(id) || typeof value !== 'string' || !value.trim()) ||
      form.questions.some((question) => question.required !== false && !Object.hasOwn(answer, question.id))
    ) {
      throw new Error('Enter an answer for each required question.');
    }
    const providerThread = record.providerThreads?.find((thread) => thread.id === turn.providerThreadId);
    const nativeThreadId = form.nativeThreadId;
    if (!nativeThreadId || providerThread?.nativeThreadId !== nativeThreadId || !providerThread.selection) {
      throw new Error('The original Codex thread is unavailable.');
    }
    if (!this.store || this.readOnlyRecords) throw new Error('Chat history is unavailable.');
    const text = form.questions
      .filter((question) => Object.hasOwn(answer, question.id))
      .map((question) => 'Answer to your question “' + question.question + '”: ' + answer[question.id].trim())
      .join('\n\n');
    const prepared = this.resolveMessage({ text, model: providerThread.selection });
    if (selectionInstanceId(prepared.selection) !== providerThread.instanceId) {
      throw new Error('The original Codex provider is unavailable.');
    }
    const savedAnswer = Object.fromEntries(values.map(([id, value]) => [id, value.trim()]));
    const updateStatus = (status, fields = {}) => {
      const next = { ...form, status, ...fields };
      this.store.saveItem(turn.id, next, turn.items.indexOf(form));
      Object.assign(form, next);
    };
    form.replying = true;
    try {
      await this.startTurn(
        {
          ...prepared,
          asyncAnswer: {
            providerThread,
            nativeThreadId,
            markDispatched: () => updateStatus('unconfirmed'),
          },
        },
        record,
      );
      updateStatus('completed', { answer: savedAnswer });
    } catch (error) {
      if (form.status === 'unconfirmed') {
        if (
          error?.notDispatched === true ||
          isProviderError(error, PROVIDER_ERROR_CODES.THREAD_BUSY) ||
          isProviderError(error, PROVIDER_ERROR_CODES.NOT_FOUND)
        ) {
          updateStatus('pending');
        } else {
          throw new Error('Answer delivery is unconfirmed. Check the original Codex thread before sending it again.');
        }
      }
      throw error;
    } finally {
      delete form.replying;
      this.emit();
    }
  }

  async reply({ id, decision, answer, chatId }) {
    const record = chatId ? this.targetRecord(chatId) : this.activeRecord();
    const run = this.runOf(record);
    for (const turn of record?.turns ?? []) {
      const asyncForm = turn.items.find(
        (item) =>
          item.kind === 'form' && item.answerChannel === 'codex-async' && item.id === id && item.status === 'pending',
      );
      if (!asyncForm) continue;
      if (asyncForm.replying) return;
      if (answer !== null) return this.submitCodexAsyncAnswer(record, turn, asyncForm, answer);
      asyncForm.status = 'declined';
      this.persistItem(turn, asyncForm);
      this.emit();
      return;
    }
    const item = run?.turn?.items.find((item) => item.id === id && item.status === 'pending');
    if (!item || !['form', 'permission'].includes(item.kind) || item.replying) return;
    if (item.answerChannel === 'codex-async') return;
    if (item.kind === 'permission' && !['once', 'always', 'reject'].includes(decision))
      throw new Error('Select an approval decision.');
    if (item.kind === 'form' && answer !== null && (typeof answer !== 'object' || Array.isArray(answer))) {
      throw new Error('Enter an answer.');
    }
    item.replying = true;
    this.emit();
    try {
      const providerThread = run.providerThread;
      await this.registry.respond({
        instanceId: providerThread?.instanceId ?? selectionInstanceId(run.chat.selection),
        threadId: run.chat.id,
        nativeThreadId: providerThread?.nativeThreadId ?? run.chat.session,
        requestId: id,
        ...(item.kind === 'form' ? { answers: answer } : { decision }),
      });
      if (item.kind === 'form' && answer !== null) item.answer = answer;
      item.status = decision === 'reject' || answer === null ? 'declined' : 'completed';
      this.persistItem(run.turn, item);
    } finally {
      delete item.replying;
      this.emit();
    }
  }
}
