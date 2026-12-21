const commands = [
  { id: 'model', description: 'Choose provider, model, and effort' },
  { id: 'clear', description: 'Start a new chat · keep history' },
  { id: 'stop', description: 'Interrupt the current operation' },
  { id: 'compact', description: 'Make room in the current context' },
];

export function parseSlashCommand(text) {
  return commands.find(({ id }) => text.trim().toLowerCase() === '/' + id)?.id ?? null;
}

export function matchSlashCommands(text) {
  const match = /^\/([a-z]*)$/i.exec(text.trim());
  if (!match) return [];
  const prefix = match[1].toLowerCase();
  return commands.filter(({ id }) => id.startsWith(prefix));
}
