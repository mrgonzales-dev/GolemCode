const STATUS_LABELS = { running: 'Working', idle: 'Idle', stopped: 'Stopped', failed: 'Failed' };

export function agentRowView(agent) {
  const status = agent.busy ? 'running' : (agent.status ?? 'idle');
  const shimmer = !agent.busy && status === 'idle' && Boolean(agent.pokeUnseen);
  return { status, label: shimmer ? 'Done' : (STATUS_LABELS[status] ?? 'Idle'), shimmer };
}

export function agentPokeNoteText(item) {
  return typeof item?.summary === 'string' ? item.summary.trim() : '';
}
