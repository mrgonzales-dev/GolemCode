import { randomUUID } from 'node:crypto';
import { permissionLevel, permissionRules } from './permissions.mjs';

export function messageIdOf(admitted) {
  const id = admitted?.data?.id ?? admitted?.id;
  return typeof id === 'string' ? id : null;
}

export function hydrateAgents(chat, agents = []) {
  chat.agents = (agents ?? []).map((agent) => ({
    ...agent,
    turns: agent.turns ?? [],
    queue: agent.queue ?? [],
    queueHeld: Boolean(agent.queueHeld),
    created: agent.created ?? agent.updated ?? 0,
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

export function isManagedSession(chat, sessionId) {
  return (
    typeof sessionId === 'string' &&
    Boolean(sessionId) &&
    (chat.agents ?? []).some((agent) => agent.session === sessionId)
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

export function agentSummary(chat, agent) {
  const status = agentStatus(chat, agent);
  const summary = {
    id: agent.id,
    parentId: agent.parentId,
    title: agent.title,
    created: agent.created ?? agent.updated ?? 0,
    updated: agent.updated ?? 0,
    busy: status === 'running',
    status,
  };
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
  chat.queueEdit = null;
  chat.emit();
}

export function removeAgent(chat, id) {
  const agent = (chat.agents ?? []).find((entry) => entry.id === id && entry.parentId === chat.current?.id);
  if (!agent) throw new Error('Agent is unavailable.');
  if (chat.runs?.has(agent.id) || chat.resumePendingFor?.(agent)) {
    throw new Error('Stop the running agent before removing it.');
  }
  chat.agents = chat.agents.filter((entry) => entry !== agent);
  chat.releaseMcp?.(agent.id);
  if (chat.selectedAgentId === agent.id) chat.selectedAgentId = null;
  if (chat.queueEdit?.chatId === agent.id) chat.queueEdit = null;
  chat.persist((store) => store.deleteChat(agent.id));
  if (agent.session && typeof chat.adapter.remove === 'function') {
    void Promise.resolve(chat.adapter.remove(agent.session)).catch(() => {});
  }
  chat.emit();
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

function draftProjectIdFor(chat, id) {
  for (const [projectId, draft] of chat.projectDrafts ?? []) {
    if (draft.id === id) return projectId;
  }
  return null;
}

export async function spawnAgent(chat, { query, model } = {}) {
  if (chat.selectedAgentId) throw new Error('Spawn agents from the main thread.');
  const cleanQuery = String(query ?? '').trim();
  if (!cleanQuery) throw new Error('Write what the agent should do after /spawn-agent.');
  if (cleanQuery.length > 64_000) throw new Error('Keep the message under 64,000 characters.');
  const parent = chat.current;
  if (!parent) throw new Error('Thread is unavailable.');
  const parentRun = chat.runs?.get(parent.id);
  if (parentRun && (parentRun.kind !== 'prompt' || !parentRun.dispatched || !parentRun.accepted)) {
    throw new Error('Wait for the current operation to finish before spawning an agent.');
  }
  const { entry, selection } = chat.resolveModel(model);
  const permission = permissionLevel(parent.permission ?? 'full-access');

  let childSession;
  let handoff;
  if (parentRun) {
    if (parent.turns.length > 1) {
      if (!parent.session) throw new Error('OpenCode could not find this thread session.');
      if (!parentRun.promptMessageId) {
        throw new Error('Could not snapshot the running thread. Try again when the turn finishes.');
      }
      childSession = await chat.adapter.fork(parent.session, { before: parentRun.promptMessageId });
    } else {
      childSession = await chat.adapter.create(parent.directory, selection, permissionRules(permission));
    }
    handoff = buildLiveHandoff(parentRun);
  } else if (parent.turns.length > 0) {
    if (!parent.session) throw new Error('OpenCode could not find this thread session.');
    childSession = await chat.adapter.fork(parent.session);
  } else {
    childSession = await chat.adapter.create(parent.directory, selection, permissionRules(permission));
  }

  const now = Date.now();
  const agent = {
    id: randomUUID(),
    parentId: parent.id,
    projectId: parent.projectId,
    directory: parent.directory,
    title: agentTitle(cleanQuery),
    updated: now,
    created: now,
    session: childSession,
    selection,
    permission,
    turns: [],
    queue: [],
    queueHeld: false,
  };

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
        prompt: cleanQuery,
        ...(handoff ? { handoff } : {}),
        files: [],
        names: [],
        context: '',
        attachments: [],
      },
      agent,
    );
    return { id: agent.id, title: agent.title };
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
    if (childSession && typeof chat.adapter.remove === 'function') {
      try {
        await chat.adapter.remove(childSession);
      } catch {
        /* Best effort cleanup for an unsaved agent session. */
      }
    }
    chat.emit();
    throw error;
  }
}
