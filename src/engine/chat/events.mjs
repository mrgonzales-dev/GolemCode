import { randomUUID } from 'node:crypto';
import { formQuestions } from './questions.mjs';
import { extractToolFileChanges } from './toolChanges.mjs';

export const MAX_CHILD_DEPTH = 5;
export const MAX_PENDING_CHILD_EVENTS = 500;
const TOOL_OUTPUT_LIMIT = 20_000;

function toolOutput(content) {
  if (!Array.isArray(content)) return undefined;
  const text = content
    .map((part) => {
      if (part?.type === 'text') return part.text;
      if (part?.type === 'file') return '[file: ' + (part.name || part.uri || 'attachment') + ']';
      return undefined;
    })
    .filter(Boolean)
    .join('\n');
  return text ? text.slice(0, TOOL_OUTPUT_LIMIT) : undefined;
}

const finalStates = {
  'session.execution.succeeded': 'completed',
  'session.execution.failed': 'failed',
  'session.execution.interrupted': 'stopped',
};

export function applyRunEvent(chat, run, event) {
  if (chat.runs?.get(run.chat.id) !== run || !run.dispatched || run.result || !event.data) return;
  const { data, type } = event;
  const session = data.form?.sessionID ?? data.sessionID;
  const root = session === run.chat.session;
  if (type === 'session.created') {
    const parent = data.parentID ?? data.info?.parentID;
    if (
      session &&
      session !== run.chat.session &&
      !chat.isManagedSession?.(session) &&
      (parent === run.chat.session || run.children.has(parent))
    ) {
      chat.markChild(run, session);
    }
  }
  if (!root && !run.children.has(session)) {
    if (chat.isManagedSession?.(session)) return;
    if (session) {
      let buffered = run.pending.get(session);
      if (!buffered) {
        buffered = [];
        run.pending.set(session, buffered);
      }
      if (buffered.length < MAX_PENDING_CHILD_EVENTS) buffered.push(event);
      if (!run.resolving.has(session)) {
        run.resolving.add(session);
        void chat.adoptSession(run, session).catch(() => {});
      }
    }
    return;
  }
  if (event.id) {
    if (run.seen.has(event.id)) return;
    run.seen.add(event.id);
  }
  if (root && Object.hasOwn(finalStates, type)) {
    chat.finish(
      run,
      finalStates[type],
      type === 'session.execution.failed'
        ? String(data.error?.message || 'OpenCode could not complete this turn.').slice(0, 1500)
        : undefined,
    );
    return;
  }
  const items = run.turn.items;
  if (root && (type === 'session.inbox.delivered' || type === 'session.inbox.cancelled')) {
    const inboxID = data.inboxID;
    const item = run.steers.get(inboxID);
    if (item && item.status === 'pending') {
      item.status = type === 'session.inbox.delivered' ? 'delivered' : 'cancelled';
      if (run.accepted) chat.persistItem(run.turn, item);
    }
    run.steers.delete(inboxID);
    if (run.accepted) chat.emit();
    return;
  }
  if (root && data.reason === 'auto' && type === 'session.compaction.started') {
    chat.setCompaction(run.chat, { status: 'running', source: 'automatic' });
  } else if (root && data.reason === 'auto' && type === 'session.compaction.ended') {
    chat.setCompaction(run.chat, { status: 'completed', source: 'automatic' });
    const item = {
      id: 'compaction:' + (event.id ?? randomUUID()),
      kind: 'compaction',
      status: 'completed',
      source: 'automatic',
      created: event.created ?? Date.now(),
    };
    items.push(item);
    if (run.accepted) chat.persistItem(run.turn, item);
  } else if (root && data.reason === 'auto' && type === 'session.compaction.failed') {
    chat.setCompaction(run.chat, undefined);
  } else if (root && ['session.text.delta', 'session.text.ended'].includes(type)) {
    const id = data.assistantMessageID + ':' + data.ordinal;
    let item = items.find((entry) => entry.id === id);
    if (!item) {
      item = { id, kind: 'text', text: '' };
      items.push(item);
    }
    if (type.endsWith('.ended') && typeof data.text === 'string') item.text = data.text;
    else if (typeof data.delta === 'string') item.text += data.delta;
    if (type === 'session.text.ended' && run.accepted) chat.persistItem(run.turn, item);
  } else if (root && type.startsWith('session.reasoning.') && typeof data.assistantMessageID === 'string') {
    const id = 'reasoning:' + data.assistantMessageID + ':' + data.ordinal;
    let item = items.find((entry) => entry.id === id);
    if (!item) {
      item = { id, kind: 'reasoning', text: '', status: 'running', created: event.created ?? Date.now() };
      items.push(item);
    }
    if (type === 'session.reasoning.ended') {
      if (typeof data.text === 'string') item.text = data.text;
      item.status = 'completed';
      item.finished = event.created ?? Date.now();
      if (run.accepted) chat.persistItem(run.turn, item);
    } else if (type === 'session.reasoning.delta' && typeof data.delta === 'string') item.text += data.delta;
  } else if (type.startsWith('session.tool.') && data.id) {
    const id = 'tool:' + session + ':' + data.id;
    let item = items.find((entry) => entry.id === id);
    if (type === 'session.tool.input.started') {
      if (data.name === 'question') return;
      if (item) {
        if ((!item.name || item.name === 'Tool') && data.name) {
          item.name = data.name;
          if (run.accepted) chat.persistItem(run.turn, item, run.chat);
        }
      } else {
        item = { id, kind: 'tool', name: data.name || 'Tool', status: 'running' };
        items.push(item);
        if (run.accepted) chat.persistItem(run.turn, item, run.chat);
      }
    } else {
      if (!item) return;
      if (type === 'session.tool.called') {
        if (data.input !== undefined) item.input = data.input;
      } else if (type === 'session.tool.input.ended') {
        if (item.input === undefined) item.input = data.text;
      } else if (type === 'session.tool.success') {
        item.status = 'completed';
        item.output = toolOutput(data.content);
        const fileChanges = extractToolFileChanges(data.metadata);
        if (fileChanges.length) item.fileChanges = fileChanges;
      } else if (type === 'session.tool.failed') {
        item.status = 'failed';
        item.error = typeof data.error?.message === 'string' ? data.error.message : 'Tool failed';
        const partial = toolOutput(data.content);
        if (partial) item.output = partial;
        const fileChanges = extractToolFileChanges(data.metadata);
        if (fileChanges.length) item.fileChanges = fileChanges;
      } else return;
      if (run.accepted) chat.persistItem(run.turn, item, run.chat);
    }
  } else if (type === 'permission.asked') {
    const item = {
      id: data.id,
      kind: 'permission',
      session,
      name: data.action,
      resources: data.resources ?? [],
      save: data.save ?? [],
      status: 'pending',
      created: event.created ?? Date.now(),
    };
    items.push(item);
    if (run.accepted) chat.persistItem(run.turn, item);
  } else if (type === 'form.created') {
    const form = data.form;
    if (items.some((entry) => entry.kind === 'form' && entry.id === form.id)) return;
    const mapped = formQuestions(form);
    const supported = 'questions' in mapped && mapped.questions.length > 0;
    const item = {
      id: form.id,
      kind: 'form',
      session,
      fields: form.fields ?? [],
      questions: supported ? mapped.questions : [],
      name: form.title,
      status: supported ? 'pending' : 'declined',
      dismissible: supported,
      created: event.created ?? Date.now(),
    };
    if (!supported) {
      const reason = 'unsupported' in mapped ? mapped.unsupported : 'an empty form';
      item.error = `GolemCode can't show ${reason}. The question was declined.`;
      void Promise.resolve(chat.adapter.reply?.(session, 'form', form.id, null)).catch(() => {});
    }
    items.push(item);
    if (run.accepted) chat.persistItem(run.turn, item);
  } else if (['permission.replied', 'form.replied', 'form.cancelled'].includes(type)) {
    const item = items.find((entry) => entry.id === (data.requestID ?? data.id));
    if (item) {
      item.status = type === 'form.cancelled' || data.reply === 'reject' ? 'declined' : 'completed';
      if (run.accepted) chat.persistItem(run.turn, item);
    }
  } else return;
  // Deltas are frequent. Renderer updates are coalesced by the window transport.
  if (run.accepted) chat.emit();
}
