export const PROJECT_DRAG_TYPE = 'application/x-golemcode-project';
export const CHAT_DRAG_TYPE = 'application/x-golemcode-chat';

/**
 * Arrange known ids in saved order while keeping new/unarranged items first.
 * With no saved order the incoming order is preserved.
 */
export function orderByPreference(items = [], preferredIds = [], getId = (item) => item?.id) {
  const input = Array.isArray(items) ? items : [];
  const preferred = Array.isArray(preferredIds) ? preferredIds : [];
  if (preferred.length === 0) return [...input];
  const preferredSet = new Set(preferred.filter((id) => typeof id === 'string' && id));
  const byId = new Map();
  for (const item of input) {
    const id = getId(item);
    if (preferredSet.has(id) && !byId.has(id)) byId.set(id, item);
  }
  const ordered = [];
  const seen = new Set();
  for (const id of preferred) {
    if (typeof id !== 'string' || seen.has(id)) continue;
    const item = byId.get(id);
    if (item !== undefined) {
      ordered.push(item);
      seen.add(id);
    }
  }
  const remaining = input.filter((item) => !seen.has(getId(item)));
  return [...remaining, ...ordered];
}

/** Move an id before/after a target id; returns null for invalid or no-op moves. */
export function moveOrder(ids, movedId, targetId, placement) {
  if (!Array.isArray(ids) || (placement !== 'before' && placement !== 'after')) return null;
  if (typeof movedId !== 'string' || typeof targetId !== 'string' || movedId === targetId) return null;
  if (!ids.includes(movedId) || !ids.includes(targetId)) return null;
  const next = ids.filter((id) => id !== movedId);
  const targetIndex = next.indexOf(targetId);
  if (targetIndex < 0) return null;
  next.splice(targetIndex + (placement === 'after' ? 1 : 0), 0, movedId);
  if (next.length === ids.length && next.every((id, index) => id === ids[index])) return null;
  return next;
}

export function dropPlacement(clientY, rectTop, rectHeight) {
  return clientY < rectTop + rectHeight / 2 ? 'before' : 'after';
}
