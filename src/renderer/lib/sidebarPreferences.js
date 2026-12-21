export const SIDEBAR_OPEN_KEY = 'golemcode:sidebar-open';
export const SIDEBAR_WIDTH_KEY = 'golemcode:sidebar-width';
export const SCOPE_KEY = 'golemcode:project-scope';
export const COLLAPSED_KEY = 'golemcode:collapsed-projects';
export const PROJECT_ORDER_KEY = 'golemcode:project-order';
export const CHAT_ORDER_KEY = 'golemcode:chat-order';
export const DEFAULT_SIDEBAR_WIDTH = 236;
export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 320;

export function clampSidebarWidth(value) {
  const numeric =
    typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(numeric)) return DEFAULT_SIDEBAR_WIDTH;
  return Math.round(Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, numeric)));
}

export function parseSidebarOpen(raw) {
  return !(raw === false || raw === 'false');
}

export function parseSidebarWidth(raw) {
  return clampSidebarWidth(raw);
}

export function parseStringArray(raw) {
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return [...new Set(parsed.filter((entry) => typeof entry === 'string'))];
}

export function parseChatOrder(raw) {
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const entries = [];
  for (const [projectId, list] of Object.entries(parsed)) {
    if (typeof projectId !== 'string' || !projectId || !Array.isArray(list)) continue;
    const clean = [...new Set(parseStringArray(list).filter((id) => id))];
    if (clean.length > 0) entries.push([projectId, clean]);
  }
  return Object.fromEntries(entries);
}

export function toggleScopeProject(scope, projectId) {
  if (!Array.isArray(scope) || !projectId) return Array.isArray(scope) ? [...scope] : [];
  return scope.includes(projectId) ? scope.filter((id) => id !== projectId) : [...new Set([...scope, projectId])];
}

export function toggleCollapsedProject(collapsed, projectId) {
  if (!Array.isArray(collapsed) || !projectId) return Array.isArray(collapsed) ? [...collapsed] : [];
  return collapsed.includes(projectId)
    ? collapsed.filter((id) => id !== projectId)
    : [...new Set([...collapsed, projectId])];
}

export function revealProjectInScope(scope, projectId) {
  if (!Array.isArray(scope) || scope.length === 0) return Array.isArray(scope) ? scope : [];
  if (!projectId || scope.includes(projectId)) return scope;
  return [];
}

export function removeProjectFromList(list, projectId) {
  if (!Array.isArray(list)) return [];
  return list.filter((id) => id !== projectId);
}
