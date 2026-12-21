import { countPatchChanges, toolDiff } from '../../shared/toolDiff.js';

function validCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function normalizePath(value) {
  if (typeof value !== 'string') return '';
  let path = value.trim().replace(/\\/g, '/');
  while (path.startsWith('./')) path = path.slice(2);
  return path;
}

function emptyStats() {
  return { paths: new Set(), additions: 0, deletions: 0 };
}

export function collectSessionChangeStats(record) {
  const stats = emptyStats();
  const turns = Array.isArray(record?.turns) ? record.turns : [];
  const recordKey = record?.id ?? 'record';
  for (const [turnIndex, turn] of turns.entries()) {
    const items = Array.isArray(turn?.items) ? turn.items : [];
    const turnKey = turn?.id ?? String(turnIndex);
    for (const [itemIndex, item] of items.entries()) {
      if (item?.kind !== 'tool' || item?.status !== 'completed') continue;
      const itemKey = item?.id ?? String(itemIndex);
      const entries = Array.isArray(item.fileChanges)
        ? item.fileChanges.filter((entry) => entry && typeof entry === 'object')
        : [];
      if (entries.length) {
        for (const [entryIndex, entry] of entries.entries()) {
          const patchCounts = entry.patch ? countPatchChanges(entry.patch) : undefined;
          const additions = validCount(entry.additions) ?? patchCounts?.additions ?? 0;
          const deletions = validCount(entry.deletions) ?? patchCounts?.deletions ?? 0;
          const path = normalizePath(entry.path);
          stats.paths.add(path || `pathless:${recordKey}:${turnKey}:${itemKey}:${entryIndex}`);
          stats.additions += additions;
          stats.deletions += deletions;
        }
        continue;
      }
      const diff = toolDiff(item);
      if (!diff) continue;
      const path = normalizePath(diff.path);
      stats.paths.add(path || `pathless:${recordKey}:${turnKey}:${itemKey}`);
      stats.additions += validCount(diff.additions) ?? 0;
      stats.deletions += validCount(diff.deletions) ?? 0;
    }
  }
  return stats;
}

export function combineSessionChangeStats(statsList = []) {
  const paths = new Set();
  let additions = 0;
  let deletions = 0;
  for (const stats of Array.isArray(statsList) ? statsList : []) {
    if (!stats) continue;
    for (const path of stats.paths ?? []) paths.add(path);
    additions += validCount(stats.additions) ?? 0;
    deletions += validCount(stats.deletions) ?? 0;
  }
  return { files: paths.size, additions, deletions };
}

export function summarizeSessionChanges(records = []) {
  return combineSessionChangeStats(
    (Array.isArray(records) ? records : []).map((record) => collectSessionChangeStats(record)),
  );
}
