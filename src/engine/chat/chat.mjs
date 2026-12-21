import { randomUUID } from 'node:crypto';
import { existsSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { supportsBackgroundCompaction, withoutBackgroundCompaction } from '../providers/opencode/index.mjs';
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
  isManagedSession,
  queueAgentCompletion,
  queueAgentPoke,
  queueOrDeferAgentCompletion,
  messageIdOf,
  removeAgent,
  removeAgentForRoot,
  selectAgent,
  spawnAgent,
  spawnAgentForRoot,
} from './agents.mjs';
import { prepareAttachments } from './attachments.mjs';
import { MAX_CHILD_DEPTH, applyRunEvent } from './events.mjs';
import { formAnswer } from './questions.mjs';
import { PERMISSION_LEVELS, normalizePermissionLevel, permissionLevel, permissionRules } from './permissions.mjs';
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
import {
  SUMMARY_IDLE_DELAY_MS,
  buildSessionSummaryPrompt,
  hasCompletedSummaryContext,
  hasSessionSummaryContext,
  sanitizeSessionSummary,
} from './summary.mjs';
import { searchChats as searchRecords } from './search.mjs';
import { buildNodeUpdatePrompt, parseNodeUpdate } from './nodeUpdate.js';
import { workspaceSnapshot } from './workspace.mjs';
import { buildTitlePrompt, hasEnoughTitleContext, hasTitleContext, sanitizeGeneratedTitle } from './titles.mjs';
import { compact, finishCompaction, onCompactionEvent } from './compaction.mjs';

export { MAX_FILE_BYTES, MAX_FILES, prepareAttachments } from './attachments.mjs';
export { PERMISSION_LEVELS, permissionLevel, permissionRules } from './permissions.mjs';
export { CLOSE_INTERRUPTION, CONTINUATION_PROMPT, MAX_AUTO_RESUMES } from './recovery.mjs';
export { MAX_CHILD_DEPTH, MAX_PENDING_CHILD_EVENTS } from './events.mjs';

const sameModel = (a, b) => a?.providerID === b?.providerID && a?.id === b?.id;

export class Chat {
  constructor(adapter, path, directory, publish = () => {}, mcp = null) {
    this.adapter = adapter;
    this.mcp = mcp;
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
    this.titleRegenerations = new Map();
    this.titleAutoAttempted = new Set();
    this.draining = new Set();
    this.selectedAgentId = null;
    this.models = [];
    this.connection = 'connecting';
    this.backgroundCompactionEnabled = true;
    this.agentPokeEnabled = true;
    this.agentPokeAutoStart = true;
    this.followUpBehavior = 'steer';
    this.queueEdit = null;
    this.closing = false;
    this.pendingResumes = new Set();
    this.summaryRegenerations = new Map();
    this.nodeUpdates = new Map();
    this.summaryAutoAttempts = new Set();
    this.summaryIdleTimers = new Map();
    this.changeStatsCache = new WeakMap();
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

  isManagedSession(sessionId) {
    return isManagedSession(this, sessionId);
  }

  /**
   * Optional provider hook: adapters translate this generic MCP descriptor into
   * their own provider-native MCP configuration. Best effort for now; a failed
   * registration must not block the turn.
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
      if (typeof this.adapter.ensureMcpServer === 'function') {
        await this.adapter.ensureMcpServer({
          name: credential.serverName,
          directory: chatRecord.directory,
          url: credential.endpoint,
          headers: { Authorization: credential.authorizationHeader },
        });
      }
      return credential;
    } catch {
      return undefined;
    }
  }

  releaseMcp(conversationId) {
    if (!this.mcp || !conversationId) return undefined;
    const removed = this.mcp.revoke(conversationId);
    if (removed && typeof this.adapter.removeMcpServer === 'function') {
      void Promise.resolve(
        this.adapter.removeMcpServer({ name: removed.serverName, directory: removed.directory }),
      ).catch(() => {});
    }
    return removed;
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
      this.backgroundCompactionEnabled = this.store.getMeta('background_compaction') !== 'off';
      this.adapter.configureBackgroundCompaction?.(this.backgroundCompactionEnabled);
      const followUp = this.store.getMeta('follow_up_behavior');
      if (followUp === 'steer' || followUp === 'queue') this.followUpBehavior = followUp;
      this.agentPokeEnabled = this.store.getMeta('agent_poke') !== 'off';
      this.agentPokeAutoStart = this.store.getMeta('agent_poke_auto_start') !== 'off';
      hydrateLoaded(this, data);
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
      this.titleRegenerations = new Map();
      this.titleAutoAttempted = new Set();
      this.selectedAgentId = null;
      this.pendingResumes = new Set();
      this.summaryRegenerations = new Map();
      this.nodeUpdates = new Map();
      this.summaryAutoAttempts = new Set();
      this.summaryIdleTimers = new Map();
      this.changeStatsCache = new WeakMap();
      this.agentPokeEnabled = true;
      this.agentPokeAutoStart = true;
      this.storageError = 'Chat records could not be opened. The original file was preserved.';
      this.readOnlyRecords = true;
    }
    this.emit();
  }

  interruptForClose() {
    interruptForClose(this);
  }

  async resumeInterruptedTurn(chatRecord = this.current) {
    return resumeInterruptedTurn(this, chatRecord);
  }

  steerable(record = this.activeRecord()) {
    const run = this.runOf(record);
    return Boolean(
      run?.kind === 'prompt' &&
      run.accepted &&
      run.dispatched &&
      !run.stopping &&
      this.compactionOf(record)?.status !== 'running',
    );
  }

  searchChats(input = {}) {
    return searchRecords({ records: this.records, projects: this.projects }, input);
  }

  snapshot() {
    // Electron serializes the snapshot on IPC delivery; main never mutates the returned view.
    const active = this.activeRecord();
    const activeAgent = activeAgentRecord(this);
    const run = this.runOf(active);
    const resuming = this.resumePendingFor(active);
    return {
      current: this.current,
      activeAgent,
      selectedAgentId: activeAgent?.id ?? null,
      agents: agentsForRoot(this, this.current.id).map((agent) => agentSummary(this, agent)),
      summaryRegenerating: this.summaryRegenerations.has(this.current.id) || this.nodeUpdates.has(this.current.id),
      titleRegenerating: this.titleRegenerations.has(this.current.id) || this.nodeUpdates.has(this.current.id),
      titleHasContext: hasTitleContext(this.current),
      projects: this.projects,
      drafts: projectDraftsForSnapshot(this),
      currentProjectId: this.currentProjectId,
      workspace: workspaceSnapshot(this),
      models: this.models,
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
        supported: supportsBackgroundCompaction(this.version),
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
          titleRegenerating: this.titleRegenerations?.has(id) ?? false,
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
    this.summaryRegenerations.clear();
    this.nodeUpdates.clear();
    this.summaryAutoAttempts.clear();
    this.titleRegenerations.clear();
    this.titleAutoAttempted.clear();
    this.changeStatsCache = new WeakMap();
    hydrateLoaded(this, data);
    for (const chat of [...this.records, ...this.agents]) {
      chat.queue ??= [];
      chat.queueHeld = Boolean(chat.queueHeld);
      if (chat.permission) chat.permission = permissionLevel(chat.permission);
      for (const turn of chat.turns) {
        if (turn.resumeAttempts === undefined) turn.resumeAttempts = 0;
      }
    }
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
    this.titleRegenerations.clear();
    this.titleAutoAttempted.clear();
    this.draining.clear();
    this.pendingAgentInjections.clear();
    this.agentCompletionTurns.clear();
    this.deferredAgentCompletions.clear();
    this.clearIdleSummaries();
    this.summaryRegenerations.clear();
    this.nodeUpdates.clear();
    this.summaryAutoAttempts.clear();
    this.changeStatsCache = new WeakMap();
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
      const catalog = await this.adapter.catalog(directory);
      if (ticket !== this.catalogTicket) return;
      this.models = catalog.models;
      this.version = catalog.version;
      this.connection = 'ready';
    } catch (error) {
      if (ticket !== this.catalogTicket) return;
      this.connection = 'offline';
      this.error = error.message;
    }
    this.emit();
    if (this.connection === 'ready') {
      for (const record of pendingResumeRecords(this)) void this.resumeInterruptedTurn(record);
      this.scheduleDrain(this.current);
      for (const agent of this.agents) this.scheduleDrain(agent);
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
    if (typeof enabled !== 'boolean' || !supportsBackgroundCompaction(this.version)) {
      throw new Error('Background compaction requires OpenCode 2.3.1 or later.');
    }
    if (!enabled && withoutBackgroundCompaction(process.env.OPENCODE_CONFIG_CONTENT) === undefined) {
      throw new Error('Set compaction.background to false in your OpenCode configuration.');
    }
    if (!this.store || this.readOnlyRecords) throw new Error('Could not save the background compaction setting.');
    this.store.writeMeta('background_compaction', enabled ? 'on' : 'off');
    this.backgroundCompactionEnabled = enabled;
    this.adapter.configureBackgroundCompaction?.(enabled);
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
    this.titleRegenerations.delete(chat.id);
    this.persistChat();
    this.emit();
  }

  requestTitleRegeneration(chatId, options = {}) {
    const result = this.beginTitleRegeneration(chatId, options);
    result.done?.catch(() => {});
    return result.outcome;
  }

  async regenerateTitle(chatId, options = {}) {
    const result = this.beginTitleRegeneration(chatId, options);
    if (result.done) return await result.done;
    return result.outcome;
  }

  beginTitleRegeneration(chatId, { automatic = false } = {}) {
    if (this.closing) return { outcome: { status: 'skipped', title: '' }, done: null };
    const record = this.records.find((entry) => entry.id === chatId);
    if (!record || record.parentId) {
      return {
        outcome: { status: 'failed', title: '', message: 'Chat is unavailable.' },
        done: null,
      };
    }
    if (automatic && record.titleSource !== 'initial') {
      return { outcome: { status: 'skipped', title: record.title }, done: null };
    }
    if (this.titleRegenerations.has(chatId) || this.nodeUpdates?.has(chatId)) {
      return { outcome: { status: 'busy', title: record.title }, done: null };
    }
    const enoughContext = automatic ? hasEnoughTitleContext(record) : hasTitleContext(record);
    if (!enoughContext) {
      return automatic
        ? { outcome: { status: 'skipped', title: record.title }, done: null }
        : {
            outcome: {
              status: 'failed',
              title: record.title,
              message: 'This chat needs a message before it can regenerate a title.',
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
          title: record.title,
          message: 'The model used by this chat is no longer available.',
        },
        done: null,
      };
    }
    if (typeof this.adapter.generateText !== 'function') {
      return {
        outcome: {
          status: 'failed',
          title: record.title,
          message: 'This provider cannot regenerate titles.',
        },
        done: null,
      };
    }
    const requestId = randomUUID();
    const prompt = buildTitlePrompt(record);
    const entry = { requestId };
    this.titleRegenerations.set(chatId, entry);
    const done = this.runTitleRegeneration(record, requestId, prompt, selection).finally(() => {
      if (this.titleRegenerations.get(chatId)?.requestId === requestId) {
        this.titleRegenerations.delete(chatId);
        if (!this.closing) this.emit();
      }
    });
    entry.done = done;
    this.emit();
    return { outcome: { status: 'started', title: record.title, requestId }, done };
  }

  async runTitleRegeneration(record, requestId, prompt, selection) {
    try {
      const raw = await this.adapter.generateText({
        directory: record.directory,
        model: selection,
        prompt,
      });
      const live = this.records.find((entry) => entry.id === record.id);
      if (this.closing || this.titleRegenerations.get(record.id)?.requestId !== requestId || !live) {
        return { status: 'skipped', title: live?.title ?? '', requestId };
      }
      const title = sanitizeGeneratedTitle(raw);
      if (!title) {
        return {
          status: 'failed',
          title: live.title,
          requestId,
          message: 'The model returned an empty title.',
        };
      }
      const changed = title !== live.title;
      live.title = title;
      live.titleSource = 'generated';
      this.persistChat(live);
      if (!this.closing) this.emit();
      return { status: changed ? 'renamed' : 'unchanged', title, requestId };
    } catch (error) {
      const live = this.records.find((entry) => entry.id === record.id);
      return {
        status: 'failed',
        title: live?.title ?? record.title,
        requestId,
        message: String(error?.message || 'Could not regenerate the title.').slice(0, 300),
      };
    }
  }

  resolveModel(input) {
    const entry = this.models.find((model) => sameModel(model, input));
    if (!entry) throw new Error('Choose an available model.');
    if (input.variant && !entry.variants.includes(input.variant)) throw new Error('This effort is unavailable.');
    return {
      entry,
      selection: { providerID: entry.providerID, id: entry.id, ...(input.variant ? { variant: input.variant } : {}) },
    };
  }

  pick(selection) {
    const active = this.activeRecord();
    if (this.runOf(active) || this.resumePendingFor(active)) {
      throw new Error('Stop the running turn before changing models.');
    }
    active.selection = this.resolveModel(selection).selection;
    this.persistChat(active);
    this.emit();
  }

  async setPermission(level) {
    const active = this.activeRecord();
    if (this.resumePendingFor(active)) throw new Error('Stop the running turn before changing permissions.');
    const normalized = normalizePermissionLevel(level);
    active.permission = normalized;
    this.error = undefined;
    this.persistChat(active);
    if (active.session) {
      try {
        await this.adapter.setPermissions(active.session, permissionRules(level));
      } catch (error) {
        if (error.status !== 404) this.error = error.message;
      }
    }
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

  beginQueuedEdit(id) {
    return beginQueuedEdit(this, id);
  }

  cancelQueuedEdit() {
    cancelQueuedEdit(this);
  }

  removeQueued(id) {
    removeQueued(this, id);
  }

  editQueued(id, input) {
    return editQueued(this, id, input);
  }

  reorderQueued(id, beforeId) {
    reorderQueued(this, id, beforeId);
  }

  scheduleDrain(chatRecord = this.activeRecord()) {
    scheduleDrain(this, chatRecord);
  }

  async drainQueue(chatRecord = this.activeRecord()) {
    return drainQueue(this, chatRecord);
  }

  async sendQueuedNow(id) {
    return sendQueuedNow(this, id);
  }

  async steerMessage(run, prepared, options) {
    return steerMessage(this, run, prepared, options);
  }

  async send(input) {
    return sendMessage(this, input);
  }

  async startTurn(
    { entry, selection, prompt, files, names, context, media = [], handoff, injection },
    chat = this.activeRecord(),
  ) {
    if (this.closing) throw new Error('GolemCode is closing.');
    const wasHeld = chat.queueHeld;
    if (chat.queueHeld) {
      chat.queueHeld = false;
      this.persistChat(chat);
    }
    const turn = {
      id: randomUUID(),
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
    };
    if (chat.parentId) chat.pokeUnseen = false;
    const run = {
      kind: 'prompt',
      chat,
      turn,
      seen: new Set(),
      children: new Set(),
      pending: new Map(),
      resolving: new Set(),
      parents: new Map(),
      steers: new Map(),
      dispatched: false,
      accepted: false,
      promptMessageId: null,
    };
    this.setCompaction(chat, undefined);
    this.cancelIdleSummary(chat.parentId ?? chat.id);
    this.runs.set(chat.id, run);
    this.emit();

    try {
      this.error = undefined;
      run.events = await this.adapter.connectEvents(
        (event) => this.event(run, event),
        (error) => {
          run.lost = error;
          if (run.accepted) void this.recover(run);
        },
      );
      if (!chat.session)
        chat.session = await this.adapter.create(chat.directory, selection, permissionRules(chat.permission));
      else {
        try {
          if (await this.adapter.active(chat.session))
            throw new Error('OpenCode is still running this chat. Try again shortly.');
          await this.adapter.select(chat.session, selection);
          await this.adapter.setPermissions(chat.session, permissionRules(chat.permission));
        } catch (error) {
          if (error.status !== 404) throw error;
          chat.session = await this.adapter.create(chat.directory, selection, permissionRules(chat.permission));
        }
      }
      if (run.lost) throw run.lost;
      if (run.cancelled) throw new Error('Send stopped.');
      run.dispatched = true;
      await this.ensureMcp(chat);
      if (run.lost) throw run.lost;
      if (run.cancelled) throw new Error('Send stopped.');
      const userText = [handoff, prompt, context].filter(Boolean).join('\n\n') || 'See attached image.';
      const admitted = await this.adapter.prompt(chat.session, {
        text: userText,
        ...(files.length ? { files } : {}),
      });
      run.promptMessageId = messageIdOf(admitted);
      run.accepted = true;
      chat.turns.push(turn);
      chat.selection = selection;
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
      throw error;
    }
  }

  async recover(run) {
    try {
      await this.adapter.stop(run.chat.session);
    } catch {
      /* A lost process may already be gone. */
    }
    this.finish(run, 'failed', 'The OpenCode event stream disconnected. Review the partial reply and try again.');
  }

  async compact(model) {
    return compact(this, model);
  }

  async updateNode(chatId) {
    const record = this.summaryRootRecord(chatId);
    const currentTitle = record?.title ?? '';
    const currentSummary = typeof record?.summary === 'string' ? record.summary : '';
    if (this.closing) return { status: 'skipped', title: currentTitle, summary: currentSummary };
    if (!record) return { status: 'failed', title: '', summary: '', message: 'Chat is unavailable.' };
    if (
      this.nodeUpdates?.has(record.id) ||
      this.summaryRegenerations?.has(record.id) ||
      this.titleRegenerations?.has(record.id)
    ) {
      return { status: 'busy', title: currentTitle, summary: currentSummary };
    }
    const agents = this.summaryAgents(record);
    if (!hasSessionSummaryContext(record, { agents })) {
      return {
        status: 'failed',
        title: currentTitle,
        summary: currentSummary,
        message: 'This thread needs some conversation before it can be updated.',
      };
    }
    if (!hasTitleContext(record)) {
      return {
        status: 'failed',
        title: currentTitle,
        summary: currentSummary,
        message: 'This chat needs a message before it can update the node.',
      };
    }
    let selection;
    try {
      if (!record.selection) throw new Error('missing selection');
      ({ selection } = this.resolveModel(record.selection));
    } catch {
      return {
        status: 'failed',
        title: currentTitle,
        summary: currentSummary,
        message: 'The model used by this chat is no longer available.',
      };
    }
    if (typeof this.adapter.generateText !== 'function') {
      return {
        status: 'failed',
        title: currentTitle,
        summary: currentSummary,
        message: 'This provider cannot update nodes.',
      };
    }
    this.cancelIdleSummary(record.id);
    const requestId = randomUUID();
    const status = this.runs.has(record.id) || this.resumePendingFor(record) ? 'running' : undefined;
    const prompt = buildNodeUpdatePrompt(record, { agents, status });
    this.nodeUpdates.set(record.id, { requestId });
    this.emit();
    try {
      const raw = await this.adapter.generateText({
        directory: record.directory,
        model: selection,
        prompt,
      });
      const live = this.summaryRootRecord(record.id);
      if (this.closing || !live || this.nodeUpdates.get(record.id)?.requestId !== requestId) {
        return { status: 'skipped', title: live?.title ?? '', summary: live?.summary ?? '' };
      }
      const parsed = parseNodeUpdate(raw);
      if (!parsed) {
        return {
          status: 'failed',
          title: live.title ?? '',
          summary: live.summary ?? '',
          message: 'Could not update the node from the model response.',
        };
      }
      const changed = parsed.title !== live.title || parsed.summary !== (live.summary ?? '');
      live.title = parsed.title;
      live.titleSource = 'generated';
      live.summary = parsed.summary;
      live.summaryUpdated = Date.now();
      this.persistChat(live);
      this.emit();
      return {
        status: changed ? 'updated' : 'unchanged',
        title: live.title,
        summary: live.summary,
        requestId,
      };
    } catch (error) {
      const live = this.summaryRootRecord(record.id);
      return {
        status: 'failed',
        title: live?.title ?? currentTitle,
        summary: live?.summary ?? currentSummary,
        message: String(error?.message || 'Could not update the node.').slice(0, 300),
      };
    } finally {
      if (this.nodeUpdates.get(record.id)?.requestId === requestId) {
        this.nodeUpdates.delete(record.id);
        if (!this.closing) this.emit();
      }
    }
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
    const turns = record.turns ?? [];
    if (turns.length <= 5 || !hasCompletedSummaryContext(record)) return;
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
    if (!record || (record.turns?.length ?? 0) <= 5) return;
    if (!hasCompletedSummaryContext(record) || this.summaryTreeBusy(record)) return;
    const existing = this.summaryRegenerations.get(record.id);
    if (existing) {
      existing.pending = true;
      return;
    }
    this.requestSummaryRegeneration(record.id, { automatic: true });
  }

  summaryAgents(record) {
    return agentsForRoot(this, record.id).map((agent) => ({
      id: agent.id,
      title: agent.title,
      status: agentStatus(this, agent),
      busy: Boolean(this.runs.has(agent.id) || this.resumePendingFor(agent)),
    }));
  }

  beginSummaryRegeneration(chatId, { automatic = false } = {}) {
    const record = this.summaryRootRecord(chatId);
    const currentSummary = typeof record?.summary === 'string' ? record.summary : '';
    if (this.closing) return { outcome: { status: 'skipped', summary: currentSummary } };
    if (!record) return { outcome: { status: 'failed', summary: '', message: 'Chat is unavailable.' } };
    if (automatic) {
      if (record.turns.length < 1 || !hasCompletedSummaryContext(record)) {
        return { outcome: { status: 'skipped', summary: currentSummary } };
      }
    }
    const agents = this.summaryAgents(record);
    if (!hasSessionSummaryContext(record, { agents })) {
      if (automatic) return { outcome: { status: 'skipped', summary: currentSummary } };
      return {
        outcome: {
          status: 'failed',
          summary: currentSummary,
          message: 'This thread needs some conversation before it can be summarized.',
        },
      };
    }
    const existing = this.summaryRegenerations.get(record.id);
    if (existing || this.nodeUpdates?.has(record.id)) {
      return {
        outcome: {
          status: 'busy',
          summary: currentSummary,
          ...(existing ? { requestId: existing.requestId } : {}),
        },
      };
    }
    if (!record.selection) {
      return {
        outcome: {
          status: 'failed',
          summary: currentSummary,
          message: 'The model used by this thread is no longer available.',
        },
      };
    }
    let selection;
    try {
      ({ selection } = this.resolveModel(record.selection));
    } catch {
      return {
        outcome: {
          status: 'failed',
          summary: currentSummary,
          message: 'The model used by this thread is no longer available.',
        },
      };
    }
    if (typeof this.adapter.generateText !== 'function') {
      return {
        outcome: {
          status: 'failed',
          summary: currentSummary,
          message: 'This provider cannot summarize this thread.',
        },
      };
    }
    if (!automatic) this.cancelIdleSummary(record.id);
    const requestId = randomUUID();
    const status = this.runs.has(record.id) || this.resumePendingFor(record) ? 'running' : undefined;
    const prompt = buildSessionSummaryPrompt(record, { agents, status });
    const entry = { requestId, pending: false, done: null };
    this.summaryRegenerations.set(record.id, entry);
    this.emit();
    const done = Promise.resolve().then(() => this.runSummaryRegeneration(record, requestId, prompt, selection));
    entry.done = done;
    return {
      outcome: { status: 'started', summary: currentSummary, requestId },
      done,
    };
  }

  requestSummaryRegeneration(chatId, { automatic = false } = {}) {
    const { outcome, done } = this.beginSummaryRegeneration(chatId, { automatic });
    if (done) void done.catch(() => {});
    return outcome;
  }

  async regenerateSummary(chatId, { automatic = false } = {}) {
    const { outcome, done } = this.beginSummaryRegeneration(chatId, { automatic });
    if (!done) return outcome;
    return await done;
  }

  async runSummaryRegeneration(record, requestId, prompt, selection) {
    let result;
    try {
      const raw = await this.adapter.generateText({
        directory: record.directory,
        model: selection,
        prompt,
      });
      const summary = sanitizeSessionSummary(raw);
      if (summary === null) throw new Error('The model returned an empty summary.');
      const live = this.summaryRootRecord(record.id);
      const entry = this.summaryRegenerations.get(record.id);
      if (this.closing || !live || entry?.requestId !== requestId) {
        result = { status: 'skipped', summary: live?.summary ?? '' };
      } else {
        const previous = live.summary ?? '';
        live.summary = summary;
        live.summaryUpdated = Date.now();
        this.persistChat(live);
        this.emit();
        result = { status: previous === summary ? 'unchanged' : 'updated', summary, requestId };
      }
    } catch (error) {
      const live = this.summaryRootRecord(record.id);
      const entry = this.summaryRegenerations.get(record.id);
      if (this.closing || !live || entry?.requestId !== requestId) {
        result = { status: 'skipped', summary: live?.summary ?? '' };
      } else {
        result = {
          status: 'failed',
          summary: live?.summary ?? '',
          requestId,
          message: String(error?.message || 'Could not summarize this thread.').slice(0, 300),
        };
      }
    } finally {
      const entry = this.summaryRegenerations.get(record.id);
      let pending = false;
      if (entry?.requestId === requestId) {
        pending = Boolean(entry.pending);
        this.summaryRegenerations.delete(record.id);
      }
      if (!this.closing) this.emit();
      if (pending && !this.closing) {
        const live = this.summaryRootRecord(record.id);
        if (live && (live.turns?.length ?? 0) > 5) this.scheduleIdleSummary(live);
        else void this.requestSummaryRegeneration(record.id, { automatic: true });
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
    if (turns.length > 5) {
      this.scheduleIdleSummary(record);
      return;
    }
    if (this.summaryAutoAttempts.has(latest.id)) return;
    this.summaryAutoAttempts.add(latest.id);
    const existing = this.summaryRegenerations.get(record.id);
    if (existing) {
      existing.pending = true;
      return;
    }
    this.requestSummaryRegeneration(record.id, { automatic: true });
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
    if (pendingSteers.length && typeof this.adapter.cancelInbox === 'function') {
      for (const inboxID of pendingSteers) {
        void Promise.resolve(this.adapter.cancelInbox(run.chat.session, inboxID)).catch(() => {});
      }
    }
    if (
      !run.chat.parentId &&
      status === 'completed' &&
      run.chat.titleSource === 'initial' &&
      !this.titleAutoAttempted.has(run.chat.id) &&
      !this.titleRegenerations.has(run.chat.id)
    ) {
      const result = this.requestTitleRegeneration(run.chat.id, { automatic: true });
      if (result.status === 'started' || result.status === 'failed') {
        this.titleAutoAttempted.add(run.chat.id);
      }
    }
  }

  markChild(run, id) {
    if (!id || run.children.has(id)) return;
    run.children.add(id);
    const buffered = run.pending.get(id);
    run.pending.delete(id);
    if (!buffered?.length) return;
    if (this.runs.get(run.chat.id) !== run || run.result) return;
    for (const bufferedEvent of buffered) this.event(run, bufferedEvent);
  }

  parentOf(run, id) {
    if (typeof this.adapter.session !== 'function') return Promise.resolve(null);
    let lookup = run.parents.get(id);
    if (!lookup) {
      lookup = Promise.resolve()
        .then(() => this.adapter.session(id))
        .then((info) => {
          const parent = info?.parentID ?? info?.info?.parentID;
          return typeof parent === 'string' ? parent : null;
        })
        .catch(() => null);
      run.parents.set(id, lookup);
    }
    return lookup;
  }

  async adoptSession(run, start) {
    try {
      if (this.isManagedSession(start)) {
        run.pending.delete(start);
        return;
      }
      const chain = [];
      const visited = new Set();
      let current = start;
      let reached = false;
      for (let level = 0; level <= MAX_CHILD_DEPTH; level += 1) {
        if (!current) break;
        if (current === run.chat.session || run.children.has(current)) {
          reached = true;
          break;
        }
        if (this.isManagedSession(current)) break;
        if (level === MAX_CHILD_DEPTH || visited.has(current)) break;
        visited.add(current);
        chain.push(current);
        current = await this.parentOf(run, current);
      }
      if (this.runs.get(run.chat.id) !== run || run.result) return;
      if (!reached) {
        run.pending.delete(start);
        return;
      }
      for (const id of chain.reverse()) this.markChild(run, id);
    } finally {
      run.resolving.delete(start);
    }
  }

  event(run, event) {
    applyRunEvent(this, run, event);
  }

  async stop() {
    return this.stopRecord(this.activeRecord());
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
    try {
      await this.adapter.stop(run.chat.session);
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

  async reply({ id, decision, answer }) {
    const run = this.runOf();
    const item = run?.turn?.items.find((item) => item.id === id && item.status === 'pending');
    if (!item || !['form', 'permission'].includes(item.kind) || item.replying) return;
    if (item.kind === 'permission' && !['once', 'always', 'reject'].includes(decision))
      throw new Error('Select an approval decision.');
    if (item.kind === 'form' && answer !== null && (typeof answer !== 'object' || Array.isArray(answer))) {
      throw new Error('Enter an answer.');
    }
    item.replying = true;
    this.emit();
    try {
      const value =
        item.kind === 'form' ? (answer === null ? null : formAnswer({ fields: item.fields }, answer)) : decision;
      await this.adapter.reply(item.session, item.kind, id, value);
      if (item.kind === 'form' && answer !== null) item.answer = answer;
      item.status = decision === 'reject' || answer === null ? 'declined' : 'completed';
      this.persistItem(run.turn, item);
    } finally {
      delete item.replying;
      this.emit();
    }
  }
}
