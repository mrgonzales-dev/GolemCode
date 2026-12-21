import { orderByPreference } from './sidebarOrder.js';

export function normalizeScopeProjectIds(projects, scopeProjectIds) {
  if (!Array.isArray(scopeProjectIds) || scopeProjectIds.length === 0) return [];
  const activeIds = new Set((projects ?? []).map((project) => project.id));
  const valid = [...new Set(scopeProjectIds.filter((id) => activeIds.has(id)))];
  return valid.length > 0 ? valid : [];
}

export function draftPreviewText(draft, { currentId, currentDraft, cachedDrafts } = {}) {
  if (!draft) return 'New chat';
  const source = draft.id === currentId ? currentDraft : cachedDrafts?.get?.(draft.id);
  const text = typeof source?.text === 'string' ? source.text : '';
  const line = text
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .find(Boolean);
  if (line) return line;
  const count = source?.attachments?.length ?? 0;
  if (count > 0) return count === 1 ? '1 attachment' : count + ' attachments';
  return 'New chat';
}

export function buildProjectSidebar({
  projects = [],
  history = [],
  drafts = [],
  scopeProjectIds = [],
  collapsedProjectIds = [],
  currentId = null,
  projectOrder = [],
  chatOrder = {},
} = {}) {
  const activeProjects = Array.isArray(projects) ? projects : [];
  const normalizedScope = normalizeScopeProjectIds(activeProjects, scopeProjectIds);
  const scopeSet = normalizedScope.length > 0 ? new Set(normalizedScope) : null;
  const collapsedSet = new Set(Array.isArray(collapsedProjectIds) ? collapsedProjectIds : []);

  const chatsByProject = new Map();
  for (const chat of history ?? []) {
    if (!chat?.projectId) continue;
    const list = chatsByProject.get(chat.projectId) ?? [];
    list.push(chat);
    chatsByProject.set(chat.projectId, list);
  }

  const draftByProject = new Map();
  for (const draft of drafts ?? []) {
    if (!draft?.projectId) continue;
    const existing = draftByProject.get(draft.projectId);
    if (!existing || (draft.updated ?? 0) > (existing.updated ?? 0)) {
      draftByProject.set(draft.projectId, draft);
    }
  }

  const grouped = activeProjects
    .map((project) => {
      const sortedChats = [...(chatsByProject.get(project.id) ?? [])]
        .sort(
          (left, right) =>
            (right.updated ?? 0) - (left.updated ?? 0) ||
            String(left.title ?? '').localeCompare(String(right.title ?? '')) ||
            String(left.id).localeCompare(String(right.id)),
        )
        .map((chat) => ({ ...chat, isCurrent: chat.id === currentId }));
      const chats = orderByPreference(sortedChats, chatOrder?.[project.id] ?? []);
      const draft = chats.length === 0 ? (draftByProject.get(project.id) ?? null) : null;
      const activityAt = Math.max(
        Number(project.updated) || 0,
        ...chats.map((chat) => Number(chat.updated) || 0),
        Number(draft?.updated) || 0,
      );
      return {
        project,
        expanded: !collapsedSet.has(project.id),
        activityAt,
        draft,
        chats,
      };
    })
    .sort(
      (left, right) =>
        right.activityAt - left.activityAt ||
        String(left.project.title ?? '').localeCompare(String(right.project.title ?? '')) ||
        String(left.project.id).localeCompare(String(right.project.id)),
    );

  const ordered = orderByPreference(grouped, projectOrder ?? [], (entry) => entry.project.id);

  return {
    scopeProjectIds: normalizedScope,
    projects: ordered.filter((entry) => !scopeSet || scopeSet.has(entry.project.id)),
    allProjectIds: ordered.map((entry) => entry.project.id),
    totalProjects: activeProjects.length,
  };
}
