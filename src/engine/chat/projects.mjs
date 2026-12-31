import { randomUUID } from 'node:crypto';
import {
  defaultProjectTitle,
  normalizeProjectTitle,
  normalizeWorkspaceRoot,
  sameWorkspaceRoot,
} from '../projects/index.mjs';
import { hydrateAgents } from './agents.mjs';
import { forgetBrowserState } from './browser.mjs';
import { forgetWorkspaceLayout, layoutFocusedThreadId, pruneThreadFromLayouts } from './panes.mjs';
import { blankChat } from './state.mjs';

export function fallbackRoot(chat) {
  try {
    return normalizeWorkspaceRoot(chat.defaultDirectory);
  } catch {
    return '/';
  }
}

export function saveProjectRecord(chat, project) {
  if (!chat.store || chat.readOnlyRecords) throw new Error('Could not save project records.');
  try {
    chat.store.saveProject(project);
    chat.storageError = undefined;
  } catch (error) {
    chat.storageError = 'Could not save chat history to disk.';
    throw error;
  }
}

export function ensureProjectForRoot(chat, root, { title } = {}) {
  const existing = chat.projects.find((project) => sameWorkspaceRoot(project.workspaceRoot, root));
  if (existing) return { project: existing, created: false };
  const cleanTitle =
    title === undefined || title === null || String(title).trim() === ''
      ? defaultProjectTitle(root)
      : normalizeProjectTitle(title);
  const now = Date.now();
  const project = {
    id: randomUUID(),
    title: cleanTitle,
    workspaceRoot: root,
    created: now,
    updated: now,
  };
  saveProjectRecord(chat, project);
  chat.projects = [project, ...chat.projects];
  return { project, created: true };
}

export function ensureDefaultProject(chat) {
  let root;
  try {
    root = normalizeWorkspaceRoot(chat.defaultDirectory);
  } catch {
    root = '/';
  }
  return ensureProjectForRoot(chat, root).project;
}

export function mostRecentPersistedChat(chat, projectId) {
  return chat.records
    .filter((entry) => entry.projectId === projectId)
    .reduce((latest, entry) => {
      if (!latest) return entry;
      return (entry.updated ?? 0) > (latest.updated ?? 0) ? entry : latest;
    }, undefined);
}

function nextChatAfterRemoval(chat, project) {
  const focusedThreadId = layoutFocusedThreadId(chat, project.id);
  const focused = focusedThreadId
    ? chat.records.find(
        (record) => record.id === focusedThreadId && !record.parentId && record.projectId === project.id,
      )
    : undefined;
  return focused ?? mostRecentPersistedChat(chat, project.id);
}

export function adoptCurrentBlankDraft(chat) {
  chat.projectDrafts ??= new Map();
  const current = chat.current;
  if (!current || !current.projectId) return null;
  if ((current.turns?.length ?? 0) > 0) return null;
  if (chat.records.some((record) => record.id === current.id)) return null;
  const existing = chat.projectDrafts.get(current.projectId);
  if (existing) return existing;
  chat.projectDrafts.set(current.projectId, current);
  return current;
}

export function ensureProjectDraft(chat, project) {
  chat.projectDrafts ??= new Map();
  const existing = chat.projectDrafts.get(project.id);
  if (existing) return existing;
  const draft = blankChat(project.workspaceRoot, project.id);
  chat.projectDrafts.set(project.id, draft);
  return draft;
}

export function forgetProjectDraft(chat, chatId) {
  if (!chat.projectDrafts) return;
  for (const [projectId, draft] of chat.projectDrafts) {
    if (draft.id === chatId) {
      chat.projectDrafts.delete(projectId);
      return;
    }
  }
}

export function isProjectDraft(chat, chatId) {
  if (!chat.projectDrafts) return false;
  for (const draft of chat.projectDrafts.values()) {
    if (draft.id === chatId) return true;
  }
  return false;
}

export function projectDraftsForSnapshot(chat) {
  if (!chat.projectDrafts) return [];
  const activeProjects = new Set(chat.projects.map((project) => project.id));
  return [...chat.projectDrafts.values()]
    .filter((draft) => activeProjects.has(draft.projectId))
    .sort((left, right) => (right.updated ?? 0) - (left.updated ?? 0))
    .map(({ id, projectId, updated }) => ({ id, projectId, updated }));
}

export function hydrateLoaded(chat, data) {
  chat.projectDrafts = new Map();
  chat.projects = Array.isArray(data.projects) ? data.projects : [];
  hydrateAgents(chat, data.agents ?? []);
  chat.selectedAgentId = null;
  const loadedRecords = data.records ?? [];
  const parentIdsWithAgents = new Set((chat.agents ?? []).map((agent) => agent.parentId));
  const staleDraftRecords = [];
  chat.records = loadedRecords.filter((record) => {
    if (record.title === 'New chat' && (record.turns?.length ?? 0) === 0 && !parentIdsWithAgents.has(record.id)) {
      staleDraftRecords.push(record);
      return false;
    }
    return true;
  });
  if (chat.projects.length === 0) {
    if (data.defaultDirectory) chat.defaultDirectory = data.defaultDirectory;
    const project = ensureDefaultProject(chat);
    chat.currentProjectId = project.id;
  } else {
    if (data.defaultDirectory) chat.defaultDirectory = data.defaultDirectory;
    const currentRecord = loadedRecords.find((entry) => entry.id === data.currentId);
    const project =
      chat.projects.find((entry) => entry.id === data.currentProjectId) ??
      chat.projects.find((entry) => entry.id === currentRecord?.projectId) ??
      chat.projects[0];
    chat.currentProjectId = project.id;
  }
  for (const record of staleDraftRecords) {
    const project = chat.projects.find((entry) => entry.id === record.projectId);
    if (!project) continue;
    record.directory = project.workspaceRoot;
    if (!chat.projectDrafts.has(project.id)) chat.projectDrafts.set(project.id, record);
    chat.persist((store) => store.deleteChat(record.id));
  }
  const rootIds = new Set(chat.records.map((entry) => entry.id));
  chat.agents = chat.agents.filter((agent) => rootIds.has(agent.parentId));
  const persistedCurrent = chat.records.find((entry) => entry.id === data.currentId);
  if (persistedCurrent) {
    const project = chat.projects.find((entry) => entry.id === persistedCurrent.projectId);
    if (project) chat.currentProjectId = project.id;
    chat.current = persistedCurrent;
  } else {
    const project = chat.projects.find((entry) => entry.id === chat.currentProjectId) ?? chat.projects[0];
    chat.current = ensureProjectDraft(chat, project);
  }
  chat.persist((store) => {
    store.setCurrent(chat.current.id);
    store.setCurrentProject(chat.currentProjectId);
  });
}

function removeProviderThreads(chat, records) {
  for (const record of records) {
    if (!record) continue;
    void Promise.resolve(chat.removeProviderThreads?.(record)).catch(() => {});
  }
}

export function listProjects(chat) {
  return chat.projects;
}

export function createProject(chat, { workspaceRoot, title } = {}) {
  const root = normalizeWorkspaceRoot(workspaceRoot, { mustExist: true });
  const result = ensureProjectForRoot(chat, root, { title });
  chat.emit();
  return result;
}

export function activateChat(chat, chatRecord) {
  const changed = chatRecord.directory !== chat.current.directory;
  chat.selectedAgentId = null;
  chat.queueEdit = null;
  chat.current = chatRecord;
  chat.setCompaction(chatRecord, undefined);
  if (chatRecord.projectId) chat.currentProjectId = chatRecord.projectId;
  chat.persist((store) => {
    store.setCurrent(chatRecord.id);
    if (chat.currentProjectId) store.setCurrentProject(chat.currentProjectId);
  });
  if (changed || chat.connection === 'offline') {
    chat.models = [];
    void chat.refresh();
  } else chat.emit();
}

export function deleteProject(chat, id, { force = false } = {}) {
  const project = chat.projects.find((entry) => entry.id === id);
  if (!project) throw new Error('Project is unavailable.');
  const chats = chat.records.filter((entry) => entry.projectId === id);
  const chatIds = new Set(chats.map((entry) => entry.id));
  const projectAgents = (chat.agents ?? []).filter((agent) => chatIds.has(agent.parentId));
  const busy = [...chats, ...projectAgents].some(
    (entry) => chat.workflow?.locked(entry.id) || chat.runs.has(entry.id) || chat.resumePendingFor(entry),
  );
  if (busy) throw new Error('Stop the running turn before deleting a project.');
  if (chats.length > 0 && force !== true) {
    throw new Error('Project still has chats. Delete them first or confirm removing its chats.');
  }
  if (!chat.store || chat.readOnlyRecords) throw new Error('Could not save project records.');
  adoptCurrentBlankDraft(chat);
  let deletedChatIds;
  try {
    deletedChatIds = chat.store.deleteProjectWithChats(id);
    chat.storageError = undefined;
  } catch (error) {
    chat.storageError = 'Could not save chat history to disk.';
    chat.emit();
    throw error;
  }
  const projectDrafts = [...(chat.projectDrafts?.values() ?? [])].filter((draft) => draft.projectId === id);
  for (const entry of [...chats, ...projectAgents, ...projectDrafts]) {
    chat.releaseMcp?.(entry.id);
    chat.cancelIdleSummary?.(entry.id);
    chat.threadUpdates?.delete(entry.id);
  }
  chat.records = chat.records.filter((entry) => entry.projectId !== id);
  chat.agents = (chat.agents ?? []).filter((agent) => !chatIds.has(agent.parentId));
  removeProviderThreads(chat, [...chats, ...projectAgents, ...projectDrafts]);
  if (chat.selectedAgentId && !chat.agents.some((agent) => agent.id === chat.selectedAgentId)) {
    chat.selectedAgentId = null;
  }
  chat.projects = chat.projects.filter((entry) => entry.id !== id);
  chat.projectDrafts?.delete(id);
  forgetBrowserState(chat, id);
  forgetWorkspaceLayout(chat, id);
  const deletedCurrent = id === chat.currentProjectId || id === chat.current.projectId;
  if (deletedCurrent) {
    let nextProject = chat.projects.reduce((latest, entry) => {
      if (!latest) return entry;
      const updated = entry.updated ?? 0;
      const latestUpdated = latest.updated ?? 0;
      if (updated > latestUpdated) return entry;
      if (updated === latestUpdated && (entry.created ?? 0) > (latest.created ?? 0)) return entry;
      return latest;
    }, undefined);
    if (!nextProject) nextProject = ensureDefaultProject(chat);
    const nextChat = mostRecentPersistedChat(chat, nextProject.id);
    const target = nextChat ?? ensureProjectDraft(chat, nextProject);
    chat.currentProjectId = nextProject.id;
    activateChat(chat, target);
  } else chat.emit();
  return { id, deletedChatIds };
}

export function openProject(chat, id) {
  if (chat.resumePendingFor(chat.current)) throw new Error('Stop the running turn before changing projects.');
  const project = chat.projects.find((entry) => entry.id === id);
  if (!project) throw new Error('Project is unavailable.');
  adoptCurrentBlankDraft(chat);
  const existing = mostRecentPersistedChat(chat, id);
  const target = existing ?? ensureProjectDraft(chat, project);
  chat.currentProjectId = project.id;
  activateChat(chat, target);
}

export function openChat(chat, id, directory) {
  if (chat.resumePendingFor(chat.current)) throw new Error('Stop the running turn before changing chats.');
  if (id) {
    const chatRecord = chat.records.find((entry) => entry.id === id);
    if (chatRecord) {
      const project = chat.projects.find((entry) => entry.id === chatRecord.projectId);
      if (!project) throw new Error('Project is unavailable.');
      chatRecord.directory = project.workspaceRoot;
      chat.currentProjectId = project.id;
      activateChat(chat, chatRecord);
      return;
    }
    const draft = [...(chat.projectDrafts?.values() ?? [])].find((entry) => entry.id === id);
    if (!draft) throw new Error('Chat is unavailable.');
    const project = chat.projects.find((entry) => entry.id === draft.projectId);
    if (!project) throw new Error('Project is unavailable.');
    draft.directory = project.workspaceRoot;
    chat.currentProjectId = project.id;
    activateChat(chat, draft);
    return;
  }
  let project;
  if (directory !== undefined && directory !== null) {
    const root = normalizeWorkspaceRoot(directory, { mustExist: true });
    project = ensureProjectForRoot(chat, root).project;
  } else {
    project =
      chat.projects.find((entry) => entry.id === chat.currentProjectId) ??
      chat.projects.find((entry) => entry.id === chat.current.projectId) ??
      ensureDefaultProject(chat);
  }
  adoptCurrentBlankDraft(chat);
  const draft = ensureProjectDraft(chat, project);
  chat.currentProjectId = project.id;
  activateChat(chat, draft);
}

export function newChat(chat, projectId = chat.currentProjectId) {
  if (chat.resumePendingFor(chat.current)) throw new Error('Stop the running turn before changing chats.');
  const project = chat.projects.find((entry) => entry.id === projectId);
  if (!project) throw new Error('Project is unavailable.');
  adoptCurrentBlankDraft(chat);
  const draft = ensureProjectDraft(chat, project);
  chat.currentProjectId = project.id;
  activateChat(chat, draft);
}

export function removeChat(chat, id) {
  const isCurrent = id === chat.current.id;
  const index = chat.records.findIndex((record) => record.id === id);
  if (index !== -1) {
    const agents = (chat.agents ?? []).filter((agent) => agent.parentId === id);
    const busy =
      chat.workflow?.locked(id) ||
      Boolean(chat.runs.get(id)) ||
      Boolean(chat.resumePendingFor(chat.records[index])) ||
      agents.some((agent) => chat.runs.has(agent.id) || chat.resumePendingFor(agent));
    if (busy) throw new Error('Stop the running turn before deleting this chat.');
    pruneThreadFromLayouts(chat, id);
    if (chat.queueEdit?.chatId === id) chat.queueEdit = null;
    chat.releaseMcp?.(id);
    chat.cancelIdleSummary?.(id);
    chat.threadUpdates?.delete(id);
    for (const agent of agents) chat.releaseMcp?.(agent.id);
    const removedRecord = chat.records[index];
    removeProviderThreads(chat, [removedRecord, ...agents]);
    const [removed] = chat.records.splice(index, 1);
    chat.agents = (chat.agents ?? []).filter((agent) => agent.parentId !== id);
    if (chat.selectedAgentId && !chat.agents.some((agent) => agent.id === chat.selectedAgentId)) {
      chat.selectedAgentId = null;
    }
    chat.persist((store) => store.deleteChat(id));
    if (!isCurrent) {
      chat.emit();
      return;
    }
    const project =
      chat.projects.find((entry) => entry.id === removed.projectId) ??
      chat.projects.find((entry) => entry.id === chat.currentProjectId) ??
      chat.projects[0] ??
      ensureDefaultProject(chat);
    const nextChat = nextChatAfterRemoval(chat, project);
    const target = nextChat ?? ensureProjectDraft(chat, project);
    chat.currentProjectId = project.id;
    activateChat(chat, target);
    return;
  }
  const draftEntry = [...(chat.projectDrafts?.entries() ?? [])].find(([, draft]) => draft.id === id);
  if (!draftEntry) throw new Error('Chat is unavailable.');
  const [projectId] = draftEntry;
  pruneThreadFromLayouts(chat, id);
  if (chat.queueEdit?.chatId === id) chat.queueEdit = null;
  chat.projectDrafts.delete(projectId);
  chat.releaseMcp?.(id);
  chat.cancelIdleSummary?.(id);
  chat.threadUpdates?.delete(id);
  void Promise.resolve(chat.removeProviderThreads?.(draftEntry[1])).catch(() => {});
  chat.persist((store) => store.deleteChat(id));
  if (!isCurrent) {
    chat.emit();
    return;
  }
  const project =
    chat.projects.find((entry) => entry.id === projectId) ??
    chat.projects.find((entry) => entry.id === chat.currentProjectId) ??
    chat.projects[0] ??
    ensureDefaultProject(chat);
  const nextChat = nextChatAfterRemoval(chat, project);
  const target = nextChat ?? ensureProjectDraft(chat, project);
  chat.currentProjectId = project.id;
  activateChat(chat, target);
}
