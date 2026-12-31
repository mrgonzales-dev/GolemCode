import { randomUUID } from 'node:crypto';
import {
  agentCompletionPrompt,
  agentHandoffPrompt,
  agentPokePrompt,
  buildAgentCompletion,
  buildAgentHandoff,
  buildAgentPoke,
  buildAgentPokeSummary,
} from './handoff.mjs';
import { permissionLevel } from './permissions.mjs';
import { selectionInstanceId } from '../providers/contracts.mjs';
import {
  activateProviderThread,
  activeProviderThread,
  buildProviderHandoff,
  createProviderThreadRecord,
  hydrateProviderThreads,
} from './providerThreads.mjs';

export function messageIdOf(admitted) {
  return admitted?.messageId ?? null;
}

export function hydrateAgents(chat, agents = []) {
  chat.agents = (agents ?? []).map((agent) => ({
    ...agent,
    turns: agent.turns ?? [],
    queue: agent.queue ?? [],
    queueHeld: Boolean(agent.queueHeld),
    created: agent.created ?? agent.updated ?? 0,
    pokeUnseen: Boolean(agent.pokeUnseen),
  }));
}

export function agentsForRoot(chat, rootId = chat.current?.id) {
  return (chat.agents ?? [])
    .filter((agent) => agent.parentId === rootId)
    .slice()
    .sort((left, right) => (right.created ?? 0) - (left.created ?? 0));
}

export function activeAgentRecord(chat) {
  if (!chat.selectedAgentId) return null;
  return (
    (chat.agents ?? []).find((agent) => agent.id === chat.selectedAgentId && agent.parentId === chat.current?.id) ??
    null
  );
}

export function agentStatus(chat, agent) {
  if (chat.runs?.has(agent.id) || chat.resumePendingFor?.(agent)) return 'running';
  const latest = agent.turns?.at(-1);
  if (!latest) return 'idle';
  if (latest.status === 'running') return 'running';
  if (latest.status === 'failed') return 'failed';
  if (latest.status === 'stopped' || latest.status === 'interrupted') return 'stopped';
  return 'idle';
}

export function agentForRoot(chat, rootId, agentId) {
  return (chat.agents ?? []).find((agent) => agent.id === agentId && agent.parentId === rootId) ?? null;
}

export function agentLatestResult(agent, maxChars = 16_000) {
  const turns = Array.isArray(agent?.turns) ? agent.turns : [];
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const visible = (turns[index]?.items ?? [])
      .filter((item) => item.kind === 'text' && typeof item.text === 'string' && item.text.trim())
      .map((item) => item.text)
      .join('\n')
      .trim();
    if (!visible) continue;
    return visible.length > maxChars ? visible.slice(0, maxChars - 1) + '…' : visible;
  }
  return '';
}

export function latestAgentError(agent) {
  const latest = agent?.turns?.at(-1);
  return typeof latest?.error === 'string' && latest.error.trim() ? latest.error : undefined;
}

export function agentStatusForRoot(chat, rootId, agentId) {
  const agent = agentForRoot(chat, rootId, agentId);
  if (!agent) throw new Error('Agent is unavailable.');
  const status = agentStatus(chat, agent);
  const result = {
    agentId: agent.id,
    title: agent.title,
    status,
    busy: status === 'running',
    latestResult: agentLatestResult(agent),
    updated: agent.updated ?? 0,
  };
  const error = latestAgentError(agent);
  if (error) result.latestError = error;
  return result;
}

export async function cancelAgentForRoot(chat, rootId, agentId) {
  const agent = agentForRoot(chat, rootId, agentId);
  if (!agent) throw new Error('Agent is unavailable.');
  const active = Boolean(chat.runs?.has(agent.id) || chat.resumePendingFor?.(agent));
  if (active) await chat.stopRecord(agent);
  return {
    agentId: agent.id,
    title: agent.title,
    status: agentStatus(chat, agent),
    cancelled: active,
  };
}

export function agentWorkingSince(chat, agent) {
  const run = chat.runs?.get(agent.id);
  const resuming = Boolean(chat.resumePendingFor?.(agent));
  const latest = agent.turns?.at(-1);
  if (!run && !resuming && latest?.status !== 'running') return null;
  if (run) {
    const turn = run.turn;
    const start = turn ? (run.resume ? (turn.items?.at(-1)?.created ?? turn.created) : turn.created) : run.startedAt;
    return Number.isFinite(start) ? start : null;
  }
  if (resuming) {
    const start = agent.turns?.at(-1)?.created ?? agent.updated ?? null;
    return Number.isFinite(start) ? start : null;
  }
  const start = latest?.created ?? agent.updated ?? null;
  return Number.isFinite(start) ? start : null;
}

export function agentSummary(chat, agent) {
  const status = agentStatus(chat, agent);
  const workingSince = agentWorkingSince(chat, agent);
  const summary = {
    id: agent.id,
    parentId: agent.parentId,
    title: agent.title,
    created: agent.created ?? agent.updated ?? 0,
    updated: agent.updated ?? 0,
    busy: status === 'running',
    status,
    pokeUnseen: Boolean(agent.pokeUnseen),
  };
  if (workingSince !== null) summary.workingSince = workingSince;
  if (agent.selection) summary.selection = agent.selection;
  return summary;
}

export function selectAgent(chat, id) {
  if (id === null || id === undefined) {
    chat.queueEdit = null;
    if (chat.selectedAgentId === null) return;
    chat.selectedAgentId = null;
    chat.emit();
    return;
  }
  const agent = (chat.agents ?? []).find((entry) => entry.id === id && entry.parentId === chat.current?.id);
  if (!agent) throw new Error('Agent is unavailable.');
  chat.selectedAgentId = agent.id;
  agent.pokeUnseen = false;
  chat.queueEdit = null;
  chat.emit();
}

function removeAgentRecord(chat, agent) {
  if (chat.runs?.has(agent.id) || chat.resumePendingFor?.(agent)) {
    throw new Error('Stop the running agent before removing it.');
  }
  for (const [rootId, queue] of [...(chat.pendingAgentInjections ?? [])]) {
    const next = queue.filter((entry) => entry.agentId !== agent.id);
    if (next.length) chat.pendingAgentInjections.set(rootId, next);
    else chat.pendingAgentInjections.delete(rootId);
  }
  chat.releaseMcp?.(agent.id);
  chat.agents = chat.agents.filter((entry) => entry !== agent);
  chat.deferredAgentCompletions?.delete?.(agent.id);
  if (chat.selectedAgentId === agent.id) chat.selectedAgentId = null;
  if (chat.queueEdit?.chatId === agent.id) chat.queueEdit = null;
  void Promise.resolve(chat.removeProviderThreads?.(agent)).catch(() => {});
  chat.persist((store) => store.deleteChat(agent.id));
  chat.emit();
}

export function removeAgent(chat, id) {
  const agent = (chat.agents ?? []).find((entry) => entry.id === id && entry.parentId === chat.current?.id);
  if (!agent) throw new Error('Agent is unavailable.');
  removeAgentRecord(chat, agent);
}

export function removeAgentForRoot(chat, rootId, agentId) {
  const agent = agentForRoot(chat, rootId, agentId);
  if (!agent) throw new Error('Agent is unavailable.');
  const removed = { agentId: agent.id, title: agent.title, removed: true };
  removeAgentRecord(chat, agent);
  return removed;
}

const HANDOFF_CLIP = 2000;

function clipHandoff(value) {
  if (value === undefined || value === null) return '';
  let text;
  if (typeof value === 'string') text = value;
  else {
    try {
      text = JSON.stringify(value);
    } catch {
      text = String(value);
    }
  }
  if (text.length > HANDOFF_CLIP) return text.slice(0, HANDOFF_CLIP) + '…';
  return text;
}

export function agentTitle(query) {
  return String(query ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 58);
}

export function buildLiveHandoff(run) {
  const turn = run?.turn;
  if (!turn) return null;
  const lines = [
    'Context snapshot from the parent thread (captured while the parent was still working).',
    'The parent session continues independently; use this as background only.',
    '',
    'Parent request:',
    turn.text || '(no text)',
  ];
  if (Array.isArray(turn.attachments) && turn.attachments.length) {
    lines.push('', 'Attachments: ' + turn.attachments.join(', '));
  }
  const visible = (turn.items ?? [])
    .filter((item) => item.kind === 'text' && typeof item.text === 'string' && item.text)
    .map((item) => item.text)
    .join('\n');
  lines.push('', 'Parent progress so far:', visible || '(no visible output yet)');
  const tools = (turn.items ?? []).filter((item) => item.kind === 'tool');
  if (tools.length) {
    lines.push('', 'Tools so far:');
    for (const tool of tools) {
      lines.push(`- ${tool.name || 'Tool'} [${tool.status || 'running'}]`);
      if (tool.input !== undefined) lines.push('  Input: ' + clipHandoff(tool.input));
      if (tool.error) lines.push('  Error: ' + clipHandoff(tool.error));
      else if (tool.output) lines.push('  Output: ' + clipHandoff(tool.output));
    }
  }
  lines.push('', 'Your task:');
  return lines.join('\n');
}

export function resolveHandoffModel(chat, root, agent) {
  for (const candidate of [root?.selection, agent?.selection]) {
    if (!candidate) continue;
    chat.assertProviderEnabled?.(candidate);
    try {
      return chat.resolveModel(candidate);
    } catch {
      // Try the next candidate before failing.
    }
  }
  throw new Error('Choose an available model for the main thread before handing off an agent.');
}

export function canDeliverInjection(chat, root) {
  if (!root || root.parentId || chat.closing) return false;
  if (!(chat.current?.id === root.id || (chat.records ?? []).some((record) => record.id === root.id))) return false;
  if (chat.workflow?.locked(root.id) || chat.runs.get(root.id) || chat.resumePendingFor?.(root)) return false;
  if (chat.compactionOf?.(root)?.status === 'running') return false;
  if (root.queue?.length || chat.queueEdit?.chatId === root.id || chat.draining?.has(root.id)) return false;
  return true;
}

function removeInjectionEntry(chat, rootId, entry) {
  const queue = chat.pendingAgentInjections?.get(rootId);
  if (!queue) return;
  const index = queue.indexOf(entry);
  if (index !== -1) queue.splice(index, 1);
  if (!queue.length) chat.pendingAgentInjections.delete(rootId);
}

function liveInjectionEntries(chat, rootId) {
  const queue = chat.pendingAgentInjections?.get(rootId);
  if (!queue?.length) {
    if (queue) chat.pendingAgentInjections.delete(rootId);
    return [];
  }
  const live = queue.filter(
    (entry) =>
      entry.kind !== 'poke' ||
      (chat.agentPokeEnabled &&
        chat.agentPokeAutoStart &&
        (chat.agents ?? []).some((agent) => agent.id === entry.agentId && agent.parentId === rootId)),
  );
  if (live.length !== queue.length) {
    if (live.length) chat.pendingAgentInjections.set(rootId, live);
    else chat.pendingAgentInjections.delete(rootId);
  }
  return live;
}

export function deliverInjection(chat, root, entry) {
  void chat.startTurn(entry.prepared, root).then(
    () => removeInjectionEntry(chat, root.id, entry),
    (error) => {
      delete entry.delivering;
      chat.error = error?.message || 'Could not deliver the agent handoff.';
      chat.emit();
    },
  );
}

export function flushAgentInjections(chat, root) {
  if (!root || root.parentId || chat.closing) return;
  const queue = liveInjectionEntries(chat, root.id);
  if (!queue.length) return;
  if (!canDeliverInjection(chat, root)) return;
  const entry = queue.find((item) => !item.delivering);
  if (!entry) return;
  entry.delivering = true;
  deliverInjection(chat, root, entry);
}

export async function handoffAgent(chat, id) {
  const agent = chat.agentById(id);
  if (!agent) throw new Error('Agent is unavailable.');
  const run = chat.runs.get(agent.id);
  if (run && run.kind !== 'prompt') throw new Error('Wait for the agent to finish compacting before handing it off.');
  const resuming = Boolean(chat.resumePendingFor?.(agent));
  if (!run && !resuming && !agent.turns?.length) throw new Error('This agent has no work to hand off.');
  const root = chat.current;
  if (!root) throw new Error('Thread is unavailable.');
  const { entry, selection } = resolveHandoffModel(chat, root, agent);
  const active = Boolean(run || resuming);
  const mode = active ? 'takeover' : 'handoff';
  if (active) {
    if (run) run.suppressCompletionWake = true;
    else if (resuming) agent.suppressCompletionWake = true;
    await chat.stopRecord(agent);
    while (chat.runs.has(agent.id)) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
  const status = mode === 'takeover' ? 'stopped' : agentStatus(chat, agent);
  const prepared = {
    entry,
    selection,
    prompt: agentHandoffPrompt(agent, { mode, status }),
    handoff: buildAgentHandoff(agent, { mode, status }),
    files: [],
    names: [],
    context: '',
    attachments: [],
  };
  agent.pokeUnseen = false;
  chat.queueEdit = null;
  chat.selectedAgentId = null;
  chat.emit();
  if (canDeliverInjection(chat, root)) {
    await chat.startTurn(prepared, root);
    return { id: agent.id, title: agent.title, queued: false };
  }
  const queue = chat.pendingAgentInjections.get(root.id) ?? [];
  queue.push({ kind: 'handoff', prepared, agentId: agent.id, title: agent.title });
  chat.pendingAgentInjections.set(root.id, queue);
  chat.emit();
  return { id: agent.id, title: agent.title, queued: true };
}

export function queueAgentPoke(chat, agent, status) {
  if (status !== 'completed' || !chat.agentPokeEnabled || !agent.parentId) return;
  const willContinue = Boolean(agent.queue?.length) && !agent.queueHeld && chat.queueEdit?.chatId !== agent.id;
  if (willContinue) return;
  if (!chat.agentPokeAutoStart) {
    const next = chat.selectedAgentId !== agent.id;
    if (Boolean(agent.pokeUnseen) !== next) {
      agent.pokeUnseen = next;
      chat.emit();
    }
    return;
  }
  const root =
    chat.records.find((record) => record.id === agent.parentId) ??
    (chat.current?.id === agent.parentId ? chat.current : null);
  if (!root) return;
  let resolved;
  try {
    resolved = resolveHandoffModel(chat, root, agent);
  } catch (error) {
    chat.error = error.message;
    chat.emit();
    return;
  }
  const { entry, selection } = resolved;
  const summary = buildAgentPokeSummary(agent);
  const prepared = {
    entry,
    selection,
    prompt: agentPokePrompt(agent),
    handoff: buildAgentPoke(agent),
    files: [],
    names: [],
    context: '',
    attachments: [],
    injection: { agentId: agent.id, title: agent.title, summary },
  };
  const queue = chat.pendingAgentInjections.get(root.id) ?? [];
  queue.push({ kind: 'poke', prepared, agentId: agent.id, title: agent.title });
  chat.pendingAgentInjections.set(root.id, queue);
  flushAgentInjections(chat, root);
}

export function queueAgentCompletion(chat, agent, status, { suppressed = false } = {}) {
  if (suppressed || agent?.origin !== 'mcp') return false;
  if (!['completed', 'failed', 'stopped'].includes(status)) return false;
  const willContinue = Boolean(agent.queue?.length) && !agent.queueHeld && chat.queueEdit?.chatId !== agent.id;
  if (willContinue) return false;
  const root = rootRecordFor(chat, agent.parentId);
  if (!root) return false;
  const woken = (chat.agentCompletionTurns ??= new Set());
  const wakeKey = `${agent.id}:${agent.turns?.at(-1)?.id ?? ''}`;
  if (woken.has(wakeKey)) return false;
  let resolved;
  try {
    resolved = resolveHandoffModel(chat, root, agent);
  } catch (error) {
    chat.error = error.message;
    chat.emit();
    return false;
  }
  const { entry, selection } = resolved;
  const summary = buildAgentPokeSummary(agent);
  const prepared = {
    entry,
    selection,
    prompt: agentCompletionPrompt(agent, { status }),
    handoff: buildAgentCompletion(agent, { status }),
    files: [],
    names: [],
    context: '',
    attachments: [],
    injection: { agentId: agent.id, title: agent.title, summary },
  };
  woken.add(wakeKey);
  const queue = chat.pendingAgentInjections.get(root.id) ?? [];
  queue.push({ kind: 'completion', prepared, agentId: agent.id, title: agent.title });
  chat.pendingAgentInjections.set(root.id, queue);
  flushAgentInjections(chat, root);
  return true;
}

export function queueOrDeferAgentCompletion(chat, agent, status, options = {}) {
  if (!agent || agent.origin !== 'mcp' || options.suppressed) return false;
  if ((chat.models?.length ?? 0) > 0) return queueAgentCompletion(chat, agent, status, options);
  const deferred = (chat.deferredAgentCompletions ??= new Map());
  deferred.set(agent.id, status);
  return false;
}

function draftProjectIdFor(chat, id) {
  for (const [projectId, draft] of chat.projectDrafts ?? []) {
    if (draft.id === id) return projectId;
  }
  return null;
}

export function rootRecordFor(chat, rootId) {
  if (!rootId) return null;
  const persisted = (chat.records ?? []).find((record) => record.id === rootId && !record.parentId);
  if (persisted) return persisted;
  if (chat.current?.id === rootId && !chat.current.parentId) return chat.current;
  return null;
}

async function spawnAgentRecord(
  chat,
  parent,
  { query, model, attachments = [], title } = {},
  { origin, inheritModel } = {},
) {
  if (chat.workflow?.locked(parent.id)) throw new Error('Wait for the workflow to finish.');
  const cleanQuery = String(query ?? '').trim();
  if (!cleanQuery && !(Array.isArray(attachments) && attachments.length)) {
    throw new Error('Write what the agent should do after /spawn.');
  }
  if (cleanQuery.length > 64_000) throw new Error('Keep the message under 64,000 characters.');
  const parentRun = chat.runs?.get(parent.id);
  if (parentRun && (parentRun.kind !== 'prompt' || !parentRun.dispatched || !parentRun.accepted)) {
    throw new Error('Wait for the current operation to finish before spawning an agent.');
  }
  const requestedModel = model ?? (inheritModel ? parent.selection : undefined);
  const prepared = chat.resolveMessage({ text: cleanQuery, attachments, model: requestedModel });
  const { entry, selection, prompt, files, names, context, media } = prepared;
  const permission = permissionLevel(parent.permission ?? 'full-access');

  const agentId = randomUUID();
  const now = Date.now();
  hydrateProviderThreads(parent);
  const parentThread = activeProviderThread(parent);
  const capabilities = chat.providerCapabilities(selection);
  const sameProvider =
    Boolean(parentThread?.nativeThreadId) && parentThread.instanceId === selectionInstanceId(selection);
  const canFork = sameProvider && capabilities?.fork === true;
  const childThread = createProviderThreadRecord(agentId, selection, {
    permission,
    directory: parent.directory,
  });
  const liveHandoff = parentRun ? buildLiveHandoff(parentRun) : null;
  let providerHandoff = null;
  let shouldFork = false;
  let before = null;

  if (parentRun) {
    if (parent.turns.length > 1) {
      if (!parentThread?.nativeThreadId) throw new Error('Could not find the parent thread session.');
      if (!parentRun.promptMessageId) {
        throw new Error('Could not snapshot the running thread. Try again when the turn finishes.');
      }
      shouldFork = canFork;
      before = parentRun.promptMessageId;
    }
  } else if (parent.turns.length > 0) {
    if (!parentThread?.nativeThreadId) throw new Error('Could not find the parent thread session.');
    shouldFork = canFork;
  }

  if (shouldFork) {
    const forked = await chat.registry.forkThread({
      instanceId: parentThread.instanceId,
      sourceThreadId: parent.id,
      sourceNativeThreadId: parentThread.nativeThreadId,
      before,
      targetThreadId: agentId,
      directory: parent.directory,
      selection,
      permission,
    });
    if (typeof forked?.nativeThreadId !== 'string' || !forked.nativeThreadId) {
      throw new Error('The provider did not fork the thread.');
    }
    childThread.nativeThreadId = forked.nativeThreadId;
  } else {
    providerHandoff = buildProviderHandoff(parent);
  }
  const handoff = [providerHandoff, liveHandoff].filter(Boolean).join('\n\n') || null;

  const agent = {
    id: agentId,
    parentId: parent.id,
    projectId: parent.projectId,
    directory: parent.directory,
    title: agentTitle(title || prompt || names[0]),
    updated: now,
    created: now,
    selection,
    permission,
    providerThreads: [childThread],
    ...(origin ? { origin } : {}),
    turns: [],
    queue: [],
    queueHeld: false,
  };
  activateProviderThread(agent, childThread, childThread.nativeThreadId ?? null);

  let draftProjectId = null;
  let promoted = false;
  let previousParent = null;
  let agentAdded = false;
  try {
    draftProjectId = draftProjectIdFor(chat, parent.id);
    if (draftProjectId) {
      previousParent = { created: parent.created, updated: parent.updated };
      chat.projectDrafts.delete(draftProjectId);
      parent.created ??= now;
      parent.updated = now;
      chat.records = [parent, ...chat.records.filter((record) => record.id !== parent.id)];
      chat.persist((store) => store.setCurrent(parent.id));
      chat.persistChat(parent);
      promoted = true;
    } else if (!chat.records.some((record) => record.id === parent.id)) {
      throw new Error('Thread is unavailable.');
    }
    chat.agents.push(agent);
    agentAdded = true;
    chat.persistChat(agent);
    parent.updated = now;
    chat.persistChat(parent);
    chat.emit();
    await chat.startTurn(
      {
        entry,
        selection,
        prompt,
        ...(handoff ? { handoff } : {}),
        files,
        names,
        context,
        media,
        attachments: prepared.attachments,
      },
      agent,
    );
    const requestedTitle = title ? agentTitle(title) : null;
    if (requestedTitle && agent.title !== requestedTitle) {
      agent.title = requestedTitle;
      chat.persistChat(agent);
      chat.emit();
    }
    return agent;
  } catch (error) {
    if (agentAdded) {
      chat.agents = chat.agents.filter((entry) => entry !== agent);
      chat.persist((store) => store.deleteChat(agent.id));
    }
    if (promoted) {
      chat.records = chat.records.filter((record) => record.id !== parent.id);
      if (previousParent) {
        parent.created = previousParent.created;
        parent.updated = previousParent.updated;
      }
      chat.projectDrafts.set(draftProjectId, parent);
      chat.persist((store) => {
        store.deleteChat(parent.id);
        store.setCurrent(parent.id);
      });
    }
    chat.releaseMcp?.(agent.id);
    try {
      await chat.removeProviderThreads?.(agent);
    } catch {
      /* Best effort cleanup for an unsaved agent session. */
    }
    chat.emit();
    throw error;
  }
}

export async function spawnAgent(chat, input = {}) {
  const parent = input.chatId ? chat.targetRecord(input.chatId) : chat.current;
  if (!parent || parent.parentId) throw new Error('Thread is unavailable.');
  if (!input.chatId && chat.selectedAgentId) throw new Error('Spawn agents from the main thread.');
  const agent = await spawnAgentRecord(chat, parent, input, {});
  return { id: agent.id, title: agent.title };
}

export async function spawnAgentForRoot(chat, rootId, input = {}) {
  const parent = rootRecordFor(chat, rootId);
  if (!parent) throw new Error('Thread is unavailable.');
  const agent = await spawnAgentRecord(chat, parent, input, { origin: 'mcp', inheritModel: true });
  return {
    id: agent.id,
    title: agent.title,
    status: agentStatus(chat, agent),
    parentId: agent.parentId,
  };
}
