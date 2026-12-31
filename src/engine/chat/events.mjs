import { randomUUID } from 'node:crypto';
import { extractToolFileChanges } from './toolChanges.mjs';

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

export function applyRunEvent(chat, run, event) {
  if (chat.runs?.get(run.chat.id) !== run || !run.dispatched || run.result || !event) return;
  if (event.threadId !== run.chat.id) return;
  if (event.id) {
    if (run.seen.has(event.id)) return;
    run.seen.add(event.id);
  }
  const type = event.type;
  const data = event.data && typeof event.data === 'object' ? event.data : event;
  const created = event.created ?? data.created;

  if (type === 'turn.completed') {
    if (!['completed', 'failed', 'stopped'].includes(data.status)) return;
    chat.finish(
      run,
      data.status,
      data.status === 'failed'
        ? String(data.error?.message || 'The provider could not complete this turn.').slice(0, 1500)
        : undefined,
    );
    return;
  }

  const items = run.turn.items;
  if (type === 'steer.delivered' || type === 'steer.cancelled') {
    const steerId = data.steerId;
    const item = run.steers.get(steerId);
    if (item && item.status === 'pending') {
      item.status = type === 'steer.delivered' ? 'delivered' : 'cancelled';
      if (run.accepted) chat.persistItem(run.turn, item);
    }
    run.steers.delete(steerId);
    if (run.accepted) chat.emit();
    return;
  }

  if (type === 'compaction.started' && data.reason === 'auto') {
    chat.setCompaction(run.chat, { status: 'running', source: 'automatic' });
  } else if (type === 'compaction.completed' && data.reason === 'auto') {
    chat.setCompaction(run.chat, { status: 'completed', source: 'automatic' });
    const item = {
      id: 'compaction:' + (event.id ?? randomUUID()),
      kind: 'compaction',
      status: 'completed',
      source: 'automatic',
      created,
    };
    items.push(item);
    if (run.accepted) chat.persistItem(run.turn, item);
  } else if (type === 'compaction.failed' && data.reason === 'auto') {
    chat.setCompaction(run.chat, undefined);
  } else if (type === 'text.delta' || type === 'text.completed') {
    if (typeof data.textId !== 'string' || !data.textId) return;
    let item = items.find((entry) => entry.id === data.textId);
    if (!item) {
      item = { id: data.textId, kind: 'text', text: '' };
      items.push(item);
    }
    if (type === 'text.completed' && typeof data.text === 'string') item.text = data.text;
    else if (type === 'text.delta' && typeof data.delta === 'string') item.text += data.delta;
    if (run.workflowTurnId) {
      if (type === 'text.completed' && typeof data.text === 'string') run.workflowFinalTextId = item.id;
      else if (run.workflowFinalTextId === item.id) run.workflowFinalTextId = null;
    }
    if (type === 'text.completed' && run.accepted) chat.persistItem(run.turn, item);
  } else if (type === 'reasoning.delta' || type === 'reasoning.completed') {
    if (typeof data.reasoningId !== 'string' || !data.reasoningId) return;
    let item = items.find((entry) => entry.id === data.reasoningId);
    if (!item) {
      item = {
        id: data.reasoningId,
        kind: 'reasoning',
        text: '',
        status: 'running',
        ...(created !== undefined ? { created } : {}),
      };
      items.push(item);
    }
    if (type === 'reasoning.completed') {
      if (typeof data.text === 'string') item.text = data.text;
      item.status = 'completed';
      item.finished = created ?? Date.now();
      if (run.accepted) chat.persistItem(run.turn, item);
    } else if (typeof data.delta === 'string') {
      item.text += data.delta;
    }
  } else if (type.startsWith('tool.') && typeof data.toolId === 'string' && data.toolId) {
    const id = data.toolId;
    let item = items.find((entry) => entry.id === id);
    if (type === 'tool.started') {
      if (item) {
        if ((!item.name || item.name === 'Tool') && data.name) {
          item.name = data.name;
          if (run.accepted) chat.persistItem(run.turn, item, run.chat);
        }
      } else {
        item = {
          id,
          kind: 'tool',
          name: data.name || 'Tool',
          status: 'running',
          ...(created !== undefined ? { created } : {}),
        };
        items.push(item);
        if (run.accepted) chat.persistItem(run.turn, item, run.chat);
      }
    } else {
      if (!item) return;
      if (type === 'tool.input') {
        if (data.input !== undefined) item.input = data.input;
      } else if (type === 'tool.completed') {
        item.status = 'completed';
        item.output = toolOutput(data.content);
        const fileChanges = extractToolFileChanges(data.metadata);
        if (fileChanges.length) item.fileChanges = fileChanges;
      } else if (type === 'tool.failed') {
        item.status = 'failed';
        item.error = typeof data.error?.message === 'string' ? data.error.message : 'Tool failed';
        const partial = toolOutput(data.content);
        if (partial) item.output = partial;
        const fileChanges = extractToolFileChanges(data.metadata);
        if (fileChanges.length) item.fileChanges = fileChanges;
      } else return;
      if (run.accepted) chat.persistItem(run.turn, item, run.chat);
    }
  } else if (type === 'permission.requested') {
    const request = data.request;
    if (!request?.id || items.some((entry) => entry.id === request.id)) return;
    const item = {
      id: request.id,
      kind: 'permission',
      name: request.name,
      resources: request.resources ?? [],
      save: request.save ?? [],
      status: 'pending',
      created: created ?? Date.now(),
    };
    items.push(item);
    if (run.accepted) chat.persistItem(run.turn, item);
  } else if (type === 'permission.resolved') {
    const item = items.find((entry) => entry.id === data.requestId);
    if (!item) return;
    item.status = data.decision === 'reject' ? 'declined' : 'completed';
    if (run.accepted) chat.persistItem(run.turn, item);
  } else if (type === 'question.requested') {
    const request = data.request;
    if (!request?.id || items.some((entry) => entry.kind === 'form' && entry.id === request.id)) return;
    const questions = Array.isArray(request.questions) ? request.questions : [];
    const supported = questions.length > 0;
    const item = {
      id: request.id,
      kind: 'form',
      questions: supported ? questions : [],
      name: request.title || 'Question',
      ...(request.answerChannel === 'codex-async'
        ? { answerChannel: request.answerChannel, nativeThreadId: run.providerThread?.nativeThreadId }
        : {}),
      status: supported ? 'pending' : 'declined',
      dismissible: supported,
      created: created ?? Date.now(),
    };
    if (!supported) {
      item.error = request.error || "GolemCode can't show this question. The question was declined.";
    }
    items.push(item);
    if (run.accepted) chat.persistItem(run.turn, item);
  } else if (type === 'question.resolved') {
    const item = items.find((entry) => entry.id === data.requestId);
    if (!item) return;
    item.status = data.declined ? 'declined' : 'completed';
    if (run.accepted) chat.persistItem(run.turn, item);
  } else return;
  // Deltas are frequent. Renderer updates are coalesced by the window transport.
  if (run.accepted) chat.emit();
}
