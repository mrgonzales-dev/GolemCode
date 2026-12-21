export const MAX_FILE_CHANGES = 20;
export const MAX_PATCH_CHARS = 40_000;

function slicePatch(value) {
  return value.slice(0, MAX_PATCH_CHARS);
}

export function extractToolFileChanges(metadata) {
  if (!metadata || typeof metadata !== 'object') return [];
  const changes = [];
  const files = Array.isArray(metadata.files) ? metadata.files : [];
  for (const entry of files.slice(0, MAX_FILE_CHANGES)) {
    if (!entry || typeof entry !== 'object') continue;
    const rawPath = typeof entry.file === 'string' ? entry.file : entry.filePath;
    const path = typeof rawPath === 'string' ? rawPath.trim() : '';
    if (!path) continue;
    const change = { path };
    if (typeof entry.status === 'string' && entry.status) change.status = entry.status;
    if (Number.isSafeInteger(entry.additions) && entry.additions >= 0) change.additions = entry.additions;
    if (Number.isSafeInteger(entry.deletions) && entry.deletions >= 0) change.deletions = entry.deletions;
    if (typeof entry.patch === 'string' && entry.patch) change.patch = slicePatch(entry.patch);
    changes.push(change);
  }
  if (changes.length) return changes;
  for (const key of ['diff', 'patch']) {
    if (typeof metadata[key] === 'string' && metadata[key]) return [{ patch: slicePatch(metadata[key]) }];
  }
  return [];
}
