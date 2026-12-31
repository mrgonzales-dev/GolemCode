const commands = [
  { id: 'model', description: 'Choose provider, model, and effort' },
  { id: 'clear', description: 'Start a new chat · keep history' },
  { id: 'stop', description: 'Interrupt the current operation' },
  { id: 'compact', description: 'Make room in the current context' },
  { id: 'workflow-create', description: 'Create a project workflow', argument: true },
  { id: 'workflow-implement', description: 'Choose a project workflow to run', argument: true },
  { id: 'spawn', description: 'Spawn an agent from this thread', argument: true },
];

export function parseSlashCommand(text) {
  const clean = text.trim().toLowerCase();
  return commands.find(({ id, argument }) => !argument && clean === '/' + id)?.id ?? null;
}

export function parseSpawnCommand(text) {
  const match = /^\/spawn(?:\s+([\s\S]*))?$/i.exec(String(text ?? '').trim());
  if (!match) return null;
  return { query: (match[1] ?? '').trim() };
}

export function matchSlashCommands(text) {
  const match = /^\/([a-z-]*)$/i.exec(text.trim());
  if (!match) return [];
  const prefix = match[1].toLowerCase();
  return commands.filter(({ id }) => id.startsWith(prefix));
}

export function parseWorkflowCreateCommand(text) {
  const match = /^\/workflow-create(?:\s+([\s\S]*))?$/i.exec(String(text ?? '').trim());
  return match ? { query: (match[1] ?? '').trim() } : null;
}

export function parseWorkflowImplementCommand(text) {
  const match = /^\/workflow-implement(?:\s+([\s\S]*))?$/i.exec(String(text ?? '').trim());
  return match ? { query: (match[1] ?? '').trim() } : null;
}
