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
  if (chat.runs?.has(agent.id)) return 'running';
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
  if (chat.runs?.has(agent.id)) throw new Error('Stop the running agent before removing it.');
  chat.agents = chat.agents.filter((entry) => entry !== agent);
  if (chat.selectedAgentId === agent.id) chat.selectedAgentId = null;
  if (chat.queueEdit?.chatId === agent.id) chat.queueEdit = null;
  chat.persist((store) => store.deleteChat(agent.id));
  chat.emit();
}
