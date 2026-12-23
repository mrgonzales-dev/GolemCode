export const RIGHT_PANEL_OPEN_KEY = 'golemcode:right-panel-open';
export const RIGHT_PANEL_OPEN_BY_THREAD_KEY = 'golemcode:right-panel-open-by-thread';

export function parseRightPanelOpen(raw) {
  return raw === true || raw === 'true';
}

export function parseRightPanelOpenByThread(raw) {
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  return Object.fromEntries(
    Object.entries(parsed)
      .filter(([threadId, value]) => typeof threadId === 'string' && threadId && parseRightPanelOpen(value))
      .map(([threadId]) => [threadId, true]),
  );
}

export function setThreadRightPanelOpen(byThread, threadId, open) {
  if (typeof threadId !== 'string' || !threadId) return byThread;
  const map = byThread && typeof byThread === 'object' && !Array.isArray(byThread) ? byThread : {};
  const current = Boolean(map[threadId]);
  const next = Boolean(open);
  if (current === next) return map;
  if (next) return { ...map, [threadId]: true };
  return Object.fromEntries(Object.entries(map).filter(([id]) => id !== threadId));
}

export function toggleThreadRightPanel(byThread, threadId) {
  if (typeof threadId !== 'string' || !threadId) return byThread;
  const map = byThread && typeof byThread === 'object' && !Array.isArray(byThread) ? byThread : {};
  return setThreadRightPanelOpen(map, threadId, !map[threadId]);
}

export function seedLegacyRightPanelOpen(byThread, threadId, raw) {
  if (typeof threadId !== 'string' || !threadId || !parseRightPanelOpen(raw)) return byThread;
  const map = byThread && typeof byThread === 'object' && !Array.isArray(byThread) ? byThread : {};
  if (Object.hasOwn(map, threadId)) return map;
  return { ...map, [threadId]: true };
}

export function threadDetailsToggleState({ rightPanelOpen, workspaceMode, editorOpen = false }) {
  const disabled = Boolean(workspaceMode || editorOpen);
  return {
    pressed: !disabled && Boolean(rightPanelOpen),
    disabled,
  };
}
