import { formatWorkflowName, workflowNameKey } from '../../shared/workflowNames.js';
export function workflowArgument(value) {
  const match = /^(?:"([^"]+)"|([^"\s]+))(?:\s+([\s\S]*))?$/.exec(value.trim());
  return match ? { name: match[1] ?? match[2], prompt: match[3]?.trim() ?? '' } : null;
}
export function workflowChoices(text, items) {
  const match = /^\/workflow-implement[ \t]+("[^"]*"?|[^"\s]*)$/i.exec(text);
  if (!match) return null;
  const key = workflowNameKey(match[1].replaceAll('"', ''));
  const choices = items
    .filter((item) => workflowNameKey(item.name).includes(key))
    .sort((a, b) => Number(workflowNameKey(b.name).startsWith(key)) - Number(workflowNameKey(a.name).startsWith(key)));
  return choices.length
    ? choices.map((item) => ({ id: 'pick-' + item.id, label: item.name, description: 'Workflow', item }))
    : [{ id: 'new-workflow', label: 'Create workflow', description: items.length ? 'No matches' : 'Empty library' }];
}

export function replaceWorkflowName(text, name) {
  const suffix = text.replace(/^\/workflow-implement[ \t]+(?:"[^"]*"?|[^"\s]*)/i, '');
  return '/workflow-implement ' + formatWorkflowName(name) + (suffix || ' ');
}
