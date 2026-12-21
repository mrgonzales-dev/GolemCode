import { randomUUID } from 'node:crypto';

const COMPACTION_TIMEOUT = 120_000;
const MISSING_SESSION = 'OpenCode could not find this session. Start a new chat to continue.';

export async function compact(chat, model) {
  const chatRecord = chat.activeRecord();
  if (chat.runs.get(chatRecord.id) || chat.resumePendingFor(chatRecord)) {
    throw new Error('Stop the current operation first.');
  }
  if (!chatRecord.session) throw new Error('Send a message before compacting.');
  const { selection } = chat.resolveModel(model);
  const run = { kind: 'compaction', chat: chatRecord, inputID: 'msg_' + randomUUID() };
  const session = chatRecord.session;
  chat.cancelIdleSummary?.(chatRecord.parentId ?? chatRecord.id);
  chat.runs.set(chatRecord.id, run);
  chat.error = undefined;
  chat.setCompaction(chatRecord, { status: 'running', source: 'manual' });
  chat.emit();

  try {
    run.events = await chat.adapter.connectEvents(
      (event) => onCompactionEvent(chat, run, event),
      () => finishCompaction(chat, run, 'failed', 'Could not confirm compaction after OpenCode disconnected.'),
    );
    if (chat.runs.get(chatRecord.id) !== run) {
      run.events.close();
      return;
    }
    if (await chat.adapter.active(session)) throw new Error('OpenCode is still running this chat. Try again shortly.');
    if (chat.runs.get(chatRecord.id) !== run) return;
    await chat.adapter.select(session, selection);
    if (chat.runs.get(chatRecord.id) !== run) return;
    run.dispatched = true;
    await chat.adapter.compact(session, run.inputID);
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
          'OpenCode did not confirm compaction. Try again when the session is idle.',
        );
      }, COMPACTION_TIMEOUT);
      run.timer.unref();
    }
  } catch (error) {
    if (chat.runs.get(chatRecord.id) !== run) return;
    finishCompaction(chat, run, 'failed');
    if (error.status === 404) throw new Error(MISSING_SESSION);
    throw error;
  }
}

export function onCompactionEvent(chat, run, { type, data, created }) {
  if (chat.runs.get(run.chat.id) !== run || !run.dispatched || run.result || data?.sessionID !== run.chat.session)
    return;
  if (type === 'session.compaction.started' && data.inputID === run.inputID) {
    run.started = true;
    run.startedAt = created ?? Date.now();
  }
  let result;
  if (type === 'session.compaction.ended' && data.reason === 'manual' && run.started) {
    result = ['completed'];
  } else if (
    (type === 'session.compaction.failed' &&
      data.reason === 'manual' &&
      (data.inputID === run.inputID || run.started)) ||
    type === 'session.execution.failed'
  ) {
    result = ['failed', String(data.error?.message || 'OpenCode could not compact this session.').slice(0, 1500)];
  } else if (type === 'session.execution.interrupted') {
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
