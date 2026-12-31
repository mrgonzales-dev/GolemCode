import { randomUUID } from 'node:crypto';
import { PROVIDER_ERROR_CODES, isProviderError, selectionInstanceId } from '../providers/contracts.mjs';
import { activeProviderThread, hydrateProviderThreads } from './providerThreads.mjs';

const COMPACTION_TIMEOUT = 120_000;
const MISSING_SESSION = 'The provider could not find this session. Start a new chat to continue.';
const BUSY = 'This chat is still running. Try again shortly.';
const UNSUPPORTED = 'This provider does not support compaction.';
const CROSS_PROVIDER =
  'Send a message with this model first, or switch back to the current provider before compacting.';

export async function compact(chat, model, chatId) {
  const chatRecord = chatId ? chat.targetRecord(chatId) : chat.activeRecord();
  if (chat.workflow?.locked(chatRecord.id) || chat.runs.get(chatRecord.id) || chat.resumePendingFor(chatRecord)) {
    throw new Error('Stop the current operation first.');
  }
  hydrateProviderThreads(chatRecord);
  const providerThread = activeProviderThread(chatRecord);
  if (!providerThread?.nativeThreadId) throw new Error('Send a message before compacting.');
  const { selection } = chat.resolveModel(model);
  if ((providerThread.instanceId ?? selectionInstanceId(providerThread.selection)) !== selectionInstanceId(selection)) {
    throw new Error(CROSS_PROVIDER);
  }
  const capabilities = chat.providerCapabilities(selection);
  if (capabilities?.manualCompaction === false) throw new Error(UNSUPPORTED);
  const instanceId = providerThread.instanceId ?? selectionInstanceId(selection);
  const nativeThreadId = providerThread.nativeThreadId;
  const run = {
    kind: 'compaction',
    chat: chatRecord,
    inputID: 'msg_' + randomUUID(),
    providerThread,
    instanceId,
    nativeThreadId,
  };
  chat.cancelIdleSummary?.(chatRecord.parentId ?? chatRecord.id);
  chat.runs.set(chatRecord.id, run);
  chat.error = undefined;
  chat.setCompaction(chatRecord, { status: 'running', source: 'manual' });
  chat.emit();

  try {
    run.events = await chat.registry.connectEvents(instanceId, {
      onEvent: (event) => onCompactionEvent(chat, run, event),
      onLost: () =>
        finishCompaction(chat, run, 'failed', 'Could not confirm compaction after the provider disconnected.'),
    });
    if (chat.runs.get(chatRecord.id) !== run) {
      run.events.close();
      return;
    }
    if (await chat.registry.isThreadActive({ instanceId, nativeThreadId })) throw new Error(BUSY);
    if (chat.runs.get(chatRecord.id) !== run) return;
    run.dispatched = true;
    await chat.registry.compact({
      instanceId,
      threadId: chatRecord.id,
      nativeThreadId,
      inputId: run.inputID,
      selection,
    });
    if (chat.runs.get(chatRecord.id) !== run) return;
    run.accepted = true;
    if (run.result) finishCompaction(chat, run, ...run.result);
    else if (run.cancelled) await chat.stopRecord(chatRecord);
    else {
      run.timer = setTimeout(() => {
        finishCompaction(
          chat,
          run,
          'failed',
          'The provider did not confirm compaction. Try again when the session is idle.',
        );
      }, COMPACTION_TIMEOUT);
      run.timer.unref();
    }
  } catch (error) {
    if (chat.runs.get(chatRecord.id) !== run) return;
    finishCompaction(chat, run, 'failed');
    if (isProviderError(error, PROVIDER_ERROR_CODES.NOT_FOUND) || error?.status === 404) {
      throw new Error(MISSING_SESSION);
    }
    if (isProviderError(error, PROVIDER_ERROR_CODES.THREAD_BUSY)) throw new Error(BUSY);
    if (isProviderError(error, PROVIDER_ERROR_CODES.UNSUPPORTED)) throw new Error(UNSUPPORTED);
    throw error;
  }
}

export function onCompactionEvent(chat, run, event) {
  if (chat.runs.get(run.chat.id) !== run || !run.dispatched || run.result) return;
  if (!event || event.threadId !== run.chat.id) return;
  const type = event.type;
  const data = event.data && typeof event.data === 'object' ? event.data : event;
  const { created } = event;
  if (type === 'compaction.started' && data.reason === 'manual' && data.inputId === run.inputID) {
    run.started = true;
    run.startedAt = created ?? Date.now();
  }
  let result;
  if (type === 'compaction.completed' && data.reason === 'manual' && run.started) {
    result = ['completed'];
  } else if (
    (type === 'compaction.failed' && data.reason === 'manual' && (data.inputId === run.inputID || run.started)) ||
    (type === 'turn.completed' && data.status === 'failed')
  ) {
    result = ['failed', String(data.error?.message || 'The provider could not compact this session.').slice(0, 1500)];
  } else if (type === 'turn.completed' && data.status === 'stopped') {
    result = ['stopped'];
  }
  if (!result) return;
  if (run.accepted) finishCompaction(chat, run, ...result);
  else run.result = result;
}

export function finishCompaction(chat, run, status, message) {
  if (chat.runs.get(run.chat.id) !== run) return;
  clearTimeout(run.timer);
  run.events?.close();
  chat.runs.delete(run.chat.id);
  chat.setCompaction(run.chat, { status, message, source: 'manual' });
  if (status === 'completed') {
    const lastTurn = run.chat.turns.at(-1);
    if (lastTurn) {
      const item = {
        id: 'compaction:' + run.inputID,
        kind: 'compaction',
        status: 'completed',
        source: 'manual',
        created: run.startedAt ?? Date.now(),
        finished: Date.now(),
      };
      lastTurn.items.push(item);
      chat.persistItem(lastTurn, item);
    }
  }
  chat.emit();
  chat.scheduleDrain(run.chat);
  chat.flushAgentInjections?.(run.chat);
  const root = run.chat.parentId ? chat.summaryRootRecord?.(run.chat.parentId) : run.chat;
  if (root) chat.scheduleIdleSummary?.(root);
}
