import { randomUUID } from 'node:crypto';
import { PROVIDER_ERROR_CODES, isProviderError, selectionInstanceId } from '../providers/contracts.mjs';
import { queueOrDeferAgentCompletion } from './agents.mjs';
import { activeProviderThread, hydrateProviderThreads } from './providerThreads.mjs';
import { permissionLevel } from './permissions.mjs';
import { withRuntimeInstructions } from './runtimeInstructions.mjs';

export const CLOSE_INTERRUPTION = 'GolemCode closed before this turn finished.';
export const CONTINUATION_PROMPT =
  'Continue where you left off. Your last turn was cut short, so a command or other action it started may have finished or may still be running. Before you repeat one that changes state, confirm it did not take effect and is not still running; if you cannot tell, say so instead of repeating it.';
export const MAX_AUTO_RESUMES = 3;
const AUTO_RESUME_CAP_ERROR = 'GolemCode closed while resuming this turn too many times.';
const AUTO_RESUME_MODEL_ERROR = 'The model used by this turn is no longer available.';
const AUTO_RESUME_SESSION_ERROR = 'The provider could not find this session to continue.';
const AUTO_RESUME_ACTIVE_ERROR = 'This chat is still running. Review it before trying again.';
const NOTICE_TEXT = 'Resumed after GolemCode closed';

export function interruptTurnState(turn, now, message) {
  turn.status = 'interrupted';
  turn.finished = now;
  turn.error = message;
  const pendingSteers = [];
  for (const item of turn.items) {
    if (item.kind === 'steer') {
      if (item.status === 'pending') {
        item.status = 'cancelled';
        pendingSteers.push(item.id.slice('steer:'.length));
      }
      continue;
    }
    if (item.status === 'pending' || item.status === 'running') item.status = 'stopped';
    if (item.kind === 'reasoning' && item.finished === undefined) item.finished = now;
  }
  return pendingSteers;
}

export function markTurnFailed(chat, chatRecord, turn, message) {
  turn.status = 'failed';
  turn.finished = Date.now();
  turn.error = message;
  chat.persistChat(chatRecord);
  chat.persistTurn(chatRecord, turn);
  chat.emit();
  if (!chatRecord.parentId) chat.flushAgentInjections?.(chatRecord);
  else queueOrDeferAgentCompletion(chat, chatRecord, 'failed');
}

function normalizeRecord(chat, chatRecord) {
  chatRecord.queue ??= [];
  chatRecord.queueHeld = Boolean(chatRecord.queueHeld);
  if (chatRecord.permission) chatRecord.permission = permissionLevel(chatRecord.permission);
  hydrateProviderThreads(chatRecord);
  for (const thread of chatRecord.providerThreads ?? []) {
    if (thread.permission) thread.permission = permissionLevel(thread.permission);
  }
  for (const turn of chatRecord.turns) {
    if (turn.resumeAttempts === undefined) turn.resumeAttempts = 0;
    let changed = false;
    if (turn.status === 'running') {
      interruptTurnState(turn, Date.now(), CLOSE_INTERRUPTION);
      changed = true;
    } else {
      for (const item of turn.items) {
        if (
          turn.status === 'completed' &&
          item.kind === 'form' &&
          item.answerChannel === 'codex-async' &&
          item.status === 'pending'
        ) {
          continue;
        }
        if (item.kind === 'steer' && item.status === 'pending') {
          item.status = 'cancelled';
          changed = true;
        } else if (item.kind !== 'steer' && (item.status === 'pending' || item.status === 'running')) {
          item.status = 'stopped';
          changed = true;
        }
      }
    }
    if (changed) chat.persistTurn(chatRecord, turn);
  }
}

export function pendingResumeRecords(chat) {
  const records = [];
  const seen = new Set();
  const add = (record) => {
    if (!record || seen.has(record.id)) return;
    seen.add(record.id);
    if (chat.resumePendingFor(record)) records.push(record);
  };
  add(chat.current);
  for (const record of chat.records ?? []) add(record);
  for (const agent of chat.agents ?? []) add(agent);
  return records;
}

export function prepareRecoveryOnInit(chat) {
  chat.agents ??= [];
  chat.pendingResumes = new Set();
  for (const chatRecord of chat.records) normalizeRecord(chat, chatRecord);
  for (const agent of chat.agents) normalizeRecord(chat, agent);
  const arm = (chatRecord) => {
    if (chatRecord && !chatRecord.parentId && chat.workflow?.recover(chatRecord)) return;
    const latestTurn = chatRecord?.turns?.at(-1);
    if (latestTurn?.status !== 'interrupted') return;
    if (!chatRecord.queueHeld) {
      chatRecord.queueHeld = true;
      chat.persistChat(chatRecord);
    }
    if ((latestTurn.resumeAttempts ?? 0) >= MAX_AUTO_RESUMES) {
      latestTurn.status = 'failed';
      latestTurn.finished = Date.now();
      latestTurn.error = AUTO_RESUME_CAP_ERROR;
      chat.persistTurn(chatRecord, latestTurn);
      if (chatRecord.parentId && chatRecord.origin === 'mcp') {
        chat.deferredAgentCompletions ??= new Map();
        chat.deferredAgentCompletions.set(chatRecord.id, 'failed');
      }
    } else {
      chat.pendingResumes.add(chatRecord.id);
    }
  };
  const seen = new Set();
  const armOnce = (record) => {
    if (!record || seen.has(record.id)) return;
    seen.add(record.id);
    arm(record);
  };
  armOnce(chat.current);
  for (const chatRecord of chat.records ?? []) armOnce(chatRecord);
  for (const agent of chat.agents) armOnce(agent);
}

export function interruptForClose(chat) {
  let changed = false;
  const now = Date.now();
  for (const run of [...chat.runs.values()]) {
    if (run.kind !== 'prompt' || !run.accepted) continue;
    run.events?.close();
    const chatRecord = run.chat;
    const pendingSteers = interruptTurnState(run.turn, now, CLOSE_INTERRUPTION);
    chat.runs.delete(chatRecord.id);
    if (chat.compactionOf(chatRecord)?.status === 'running') chat.setCompaction(chatRecord, undefined);
    if (chatRecord.queue?.length) chatRecord.queueHeld = true;
    chat.persistChat(chatRecord);
    chat.persistTurn(chatRecord, run.turn);
    run.steers.clear();
    const providerThread = run.providerThread ?? activeProviderThread(chatRecord);
    const instanceId = providerThread?.instanceId ?? selectionInstanceId(chatRecord.selection);
    const nativeThreadId = providerThread?.nativeThreadId ?? chatRecord.session;
    for (const inboxID of pendingSteers) {
      void Promise.resolve(
        chat.registry.cancelSteer({ instanceId, threadId: chatRecord.id, nativeThreadId, steerId: inboxID }),
      ).catch(() => {});
    }
    changed = true;
  }
  if (changed) chat.emit();
}

export async function resumeInterruptedTurn(chat, chatRecord = chat.current) {
  if (
    chat.closing ||
    chat.readOnlyRecords ||
    chat.workflow?.locked(chatRecord.id) ||
    chat.runs.get(chatRecord.id) ||
    !chat.resumePendingFor(chatRecord)
  ) {
    return { resumed: false };
  }
  const turn = chatRecord?.turns?.at(-1);
  const dropPending = () => chat.pendingResumes?.delete?.(chatRecord.id);
  const flushRoot = () => {
    if (!chatRecord.parentId) chat.flushAgentInjections?.(chatRecord);
  };
  if (!chatRecord || !turn || turn.status !== 'interrupted') {
    dropPending();
    chat.emit();
    flushRoot();
    return { resumed: false };
  }
  if ((turn.resumeAttempts ?? 0) >= MAX_AUTO_RESUMES) {
    dropPending();
    markTurnFailed(chat, chatRecord, turn, AUTO_RESUME_CAP_ERROR);
    return { resumed: false };
  }
  hydrateProviderThreads(chatRecord);
  const providerThread = activeProviderThread(chatRecord);
  if (chat.isProviderDisabled?.(providerThread ?? chatRecord.selection)) return { resumed: false };
  const nativeThreadId = providerThread?.nativeThreadId ?? chatRecord.session;
  if (!nativeThreadId) {
    dropPending();
    markTurnFailed(chat, chatRecord, turn, AUTO_RESUME_SESSION_ERROR);
    return { resumed: false };
  }
  let selection;
  try {
    ({ selection } = chat.resolveModel(chatRecord.selection));
  } catch {
    dropPending();
    markTurnFailed(chat, chatRecord, turn, AUTO_RESUME_MODEL_ERROR);
    return { resumed: false };
  }
  const instanceId = providerThread?.instanceId ?? selectionInstanceId(selection);
  const permission = permissionLevel(chatRecord.permission ?? providerThread?.permission ?? 'full-access');
  turn.resumeAttempts = (turn.resumeAttempts ?? 0) + 1;
  turn.status = 'running';
  delete turn.finished;
  delete turn.error;
  turn.items.push({
    id: 'resume:' + randomUUID(),
    kind: 'notice',
    status: 'completed',
    text: NOTICE_TEXT,
    created: Date.now(),
  });
  const run = {
    kind: 'prompt',
    chat: chatRecord,
    turn,
    seen: new Set(),
    steers: new Map(),
    dispatched: false,
    accepted: true,
    resume: true,
    promptMessageId: null,
    pendingProviderEvents: [],
    providerThread,
    providerCapabilities: chat.providerCapabilities(selection),
  };
  chat.setCompaction(chatRecord, undefined);
  dropPending();
  chat.cancelIdleSummary?.(chatRecord.parentId ?? chatRecord.id);
  chat.runs.set(chatRecord.id, run);
  chat.persistChat(chatRecord);
  chat.persistTurn(chatRecord, turn);
  chat.emit();

  const fail = (message) => {
    if (chat.runs.get(chatRecord.id) !== run) return;
    run.events?.close();
    chat.runs.delete(chatRecord.id);
    markTurnFailed(chat, chatRecord, turn, message);
  };

  try {
    run.events = await chat.registry.connectEvents(instanceId, {
      onEvent: (event) => chat.event(run, event),
      onLost: (error) => {
        run.lost = error;
        if (run.accepted) void chat.recover(run);
      },
    });
    if (chat.runs.get(chatRecord.id) !== run || run.cancelled) return { resumed: false };
    if (await chat.registry.isThreadActive({ instanceId, nativeThreadId })) {
      fail(AUTO_RESUME_ACTIVE_ERROR);
      return { resumed: false };
    }
    if (chat.runs.get(chatRecord.id) !== run || run.cancelled) return { resumed: false };
    run.dispatched = true;
    const mcpServer = run.providerCapabilities?.mcp !== false ? await chat.ensureMcp(chatRecord) : undefined;
    if (chat.runs.get(chatRecord.id) !== run || run.cancelled) return { resumed: false };
    const admitted = await chat.registry.startTurn({
      instanceId,
      threadId: chatRecord.id,
      nativeThreadId,
      directory: chatRecord.directory,
      selection,
      permission,
      message: { id: turn.id, text: withRuntimeInstructions(CONTINUATION_PROMPT), files: [] },
      ...(mcpServer ? { mcpServer } : {}),
    });
    run.promptMessageId = admitted?.messageId ?? null;
    if (chat.runs.get(chatRecord.id) !== run) return { resumed: true };
    chat.flushProviderEvents(run);
    if (run.result) chat.finish(run, ...run.result);
    else if (run.lost) void chat.recover(run);
    else if (run.cancelled) void chat.stopRecord(chatRecord).catch(() => {});
    else {
      chat.persistTurn(chatRecord, turn);
      chat.emit();
    }
    return { resumed: true };
  } catch (error) {
    if (chat.runs.get(chatRecord.id) !== run) return { resumed: false };
    const missing = isProviderError(error, PROVIDER_ERROR_CODES.NOT_FOUND) || error?.status === 404;
    const busy = isProviderError(error, PROVIDER_ERROR_CODES.THREAD_BUSY);
    const message = missing
      ? AUTO_RESUME_SESSION_ERROR
      : busy
        ? AUTO_RESUME_ACTIVE_ERROR
        : error?.message || 'GolemCode could not resume this turn.';
    fail(message);
    return { resumed: false };
  }
}
