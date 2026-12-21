export function orderWorkspaceThreads(threads, orderedIds) {
  const list = Array.isArray(threads) ? threads : [];
  if (!Array.isArray(orderedIds) || orderedIds.length === 0) return [...list];
  const byId = new Map(list.map((thread) => [thread.id, thread]));
  const result = [];
  const seen = new Set();
  for (const id of orderedIds) {
    if (seen.has(id) || !byId.has(id)) continue;
    seen.add(id);
    result.push(byId.get(id));
  }
  for (const thread of list) {
    if (seen.has(thread.id)) continue;
    result.push(thread);
  }
  return result;
}
