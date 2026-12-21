import { countPatchChanges, parsePatch, toolDiff } from '../../shared/toolDiff.js';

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

function hasPatchBody(lines) {
  return lines.some((line) => line.type !== 'hunk');
}

export function collectRecordChangeDetails(record, source = {}) {
  const sourceId = source?.id ?? record?.id ?? 'record';
  const sourceKind = source?.kind === 'agent' ? 'agent' : 'thread';
  const sourceTitle =
    (typeof source?.title === 'string' && source.title.trim()) || (sourceKind === 'agent' ? 'Agent' : 'Main thread');
  const changes = [];
  const turns = Array.isArray(record?.turns) ? record.turns : [];
  for (const [turnIndex, turn] of turns.entries()) {
    const items = Array.isArray(turn?.items) ? turn.items : [];
    const turnKey = turn?.id ?? String(turnIndex);
    for (const [itemIndex, item] of items.entries()) {
      if (item?.kind !== 'tool' || item?.status !== 'completed') continue;
      const itemKey = item?.id ?? String(itemIndex);
      const toolName = item?.name || 'tool';
      const entries = Array.isArray(item.fileChanges)
        ? item.fileChanges.filter((entry) => entry && typeof entry === 'object')
        : [];
      if (entries.length) {
        for (const [entryIndex, entry] of entries.entries()) {
          const patchCounts = entry.patch ? countPatchChanges(entry.patch) : undefined;
          const additions = validCount(entry.additions) ?? patchCounts?.additions ?? 0;
          const deletions = validCount(entry.deletions) ?? patchCounts?.deletions ?? 0;
          const path = normalizePath(entry.path);
          let lines = null;
          if (typeof entry.patch === 'string' && entry.patch) {
            const parsed = parsePatch(entry.patch);
            if (hasPatchBody(parsed)) lines = parsed;
          }
          if (!lines && entries.length === 1) {
            lines = toolDiff(item)?.lines ?? null;
          }
          changes.push({
            id: `${sourceId}:${turnKey}:${itemKey}:${entryIndex}`,
            sourceId,
            sourceKind,
            sourceTitle,
            path,
            pathKey: path || `pathless:${sourceId}:${turnKey}:${itemKey}:${entryIndex}`,
            toolName,
            additions,
            deletions,
            lines,
          });
        }
        continue;
      }
      const diff = toolDiff(item);
      if (!diff) continue;
      const path = normalizePath(diff.path);
      changes.push({
        id: `${sourceId}:${turnKey}:${itemKey}`,
        sourceId,
        sourceKind,
        sourceTitle,
        path,
        pathKey: path || `pathless:${sourceId}:${turnKey}:${itemKey}`,
        toolName,
        additions: validCount(diff.additions) ?? 0,
        deletions: validCount(diff.deletions) ?? 0,
        lines: diff.lines,
      });
    }
  }
  return changes;
}

export function summarizeNodeChanges(sources = []) {
  const filesByKey = new Map();
  let additions = 0;
  let deletions = 0;
  for (const source of Array.isArray(sources) ? sources : []) {
    if (!source) continue;
    for (const change of collectRecordChangeDetails(source.record, source)) {
      let file = filesByKey.get(change.pathKey);
      if (!file) {
        file = { key: change.pathKey, path: change.path, additions: 0, deletions: 0, changes: [] };
        filesByKey.set(change.pathKey, file);
      }
      file.additions += change.additions;
      file.deletions += change.deletions;
      file.changes.push(change);
      additions += change.additions;
      deletions += change.deletions;
    }
  }
  const files = [...filesByKey.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { files, totals: { files: files.length, additions, deletions } };
}
