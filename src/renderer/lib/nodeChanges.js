import { workspaceChangesView } from './workspaceChanges.js';

const count = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0);
const text = (value) => (typeof value === 'string' ? value.trim() : '');
const LINE_TYPES = new Set(['hunk', 'add', 'del', 'context']);

function changeLines(lines) {
  if (!Array.isArray(lines)) return [];
  return lines
    .filter((line) => line && typeof line === 'object' && LINE_TYPES.has(line.type) && typeof line.text === 'string')
    .map((line) => ({
      type: line.type,
      oldLine: line.oldLine ?? null,
      newLine: line.newLine ?? null,
      text: line.text,
    }));
}

function changeView(change, index) {
  if (!change || typeof change !== 'object') return null;
  const sourceKind = change.sourceKind === 'agent' ? 'agent' : 'thread';
  const additions = count(change.additions);
  const deletions = count(change.deletions);
  const lines = changeLines(change.lines);
  return {
    key: change.key || change.id || String(index),
    sourceId: change.sourceId,
    sourceKind,
    sourceTitle: text(change.sourceTitle) || (sourceKind === 'agent' ? 'Agent' : 'Main thread'),
    toolName: text(change.toolName) || 'tool',
    additions,
    deletions,
    additionsLabel: `+${additions}`,
    deletionsLabel: `-${deletions}`,
    lines,
    hasDiff: lines.length > 0,
  };
}

function fileView(file) {
  if (!file || typeof file !== 'object' || !Array.isArray(file.changes)) return null;
  const path = text(file.path);
  const displayPath = path || 'Unnamed patch';
  const additions = count(file.additions);
  const deletions = count(file.deletions);
  return {
    key: typeof file.key === 'string' && file.key ? file.key : displayPath,
    path,
    displayPath,
    additions,
    deletions,
    additionsLabel: `+${additions}`,
    deletionsLabel: `-${deletions}`,
    changes: file.changes.map(changeView).filter(Boolean),
  };
}

export function nodeChangesView(details = {}) {
  return {
    title: text(details?.title) || 'Untitled thread',
    summary: workspaceChangesView(details?.totals),
    files: Array.isArray(details?.files) ? details.files.map(fileView).filter(Boolean) : [],
  };
}
