import { randomUUID } from 'node:crypto';
import {
  defaultProjectTitle,
  normalizeProjectTitle,
  normalizeWorkspaceRoot,
  sameWorkspaceRoot,
} from '../projects/index.mjs';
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

export function hydrateLoaded(chat, data) {
  chat.projects = Array.isArray(data.projects) ? data.projects : [];
  chat.records = data.records ?? [];
  if (chat.projects.length === 0) {
    if (data.defaultDirectory) chat.defaultDirectory = data.defaultDirectory;
    const project = ensureDefaultProject(chat);
    chat.currentProjectId = project.id;
  } else {
    if (data.defaultDirectory) chat.defaultDirectory = data.defaultDirectory;
    const currentChat = chat.records.find((entry) => entry.id === data.currentId);
    const project =
      chat.projects.find((entry) => entry.id === data.currentProjectId) ??
      chat.projects.find((entry) => entry.id === currentChat?.projectId) ??
      chat.projects[0];
    chat.currentProjectId = project.id;
  }
  chat.current =
    chat.records.find((entry) => entry.id === data.currentId) ??
    blankChat(
      chat.projects.find((project) => project.id === chat.currentProjectId)?.workspaceRoot ?? fallbackRoot(chat),
      chat.currentProjectId,
    );
  chat.persist((store) => store.setCurrentProject(chat.currentProjectId));
}

export function sortProjects(chat) {
  chat.projects.sort((left, right) => right.updated - left.updated || right.created - left.created);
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

export function renameProject(chat, id, title) {
  const project = chat.projects.find((entry) => entry.id === id);
  if (!project) throw new Error('Project is unavailable.');
  const clean = normalizeProjectTitle(title);
  const updated = { ...project, title: clean, updated: Date.now() };
  saveProjectRecord(chat, updated);
  chat.projects = chat.projects.map((entry) => (entry.id === id ? updated : entry));
  sortProjects(chat);
  chat.emit();
  return updated;
}

export function activateChat(chat, chatRecord) {
  const changed = chatRecord.directory !== chat.current.directory;
  chat.compaction = undefined;
  chat.queueEdit = null;
  chat.current = chatRecord;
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
  if (chat.run || chat.resumePending) throw new Error('Stop the running turn before deleting a project.');
  const project = chat.projects.find((entry) => entry.id === id);
  if (!project) throw new Error('Project is unavailable.');
  const chats = chat.records.filter((entry) => entry.projectId === id);
  if (chats.length > 0 && force !== true) {
    throw new Error('Project still has chats. Delete them first or confirm removing its chats.');
  }
  if (!chat.store || chat.readOnlyRecords) throw new Error('Could not save project records.');
  let deletedChatIds;
  try {
    deletedChatIds = chat.store.deleteProjectWithChats(id);
    chat.storageError = undefined;
  } catch (error) {
    chat.storageError = 'Could not save chat history to disk.';
    chat.emit();
    throw error;
  }
  chat.records = chat.records.filter((entry) => entry.projectId !== id);
  chat.projects = chat.projects.filter((entry) => entry.id !== id);
  const deletedCurrent = id === chat.currentProjectId || id === chat.current.projectId;
  if (deletedCurrent) {
    const nextProject = chat.projects[0] ?? ensureDefaultProject(chat);
    const nextChat = chat.records.find((entry) => entry.projectId === nextProject.id);
    const target = nextChat ?? blankChat(nextProject.workspaceRoot, nextProject.id);
    chat.currentProjectId = nextProject.id;
    activateChat(chat, target);
  } else chat.emit();
  return { id, deletedChatIds };
}

export function openProject(chat, id) {
  if (chat.run || chat.resumePending) throw new Error('Stop the running turn before changing projects.');
  const project = chat.projects.find((entry) => entry.id === id);
  if (!project) throw new Error('Project is unavailable.');
  const existing = chat.records.find((entry) => entry.projectId === id);
  const chatRecord = existing ?? blankChat(project.workspaceRoot, project.id);
  chat.currentProjectId = project.id;
  activateChat(chat, chatRecord);
}

export function openChat(chat, id, directory) {
  if (chat.run || chat.resumePending) throw new Error('Stop the running turn before changing chats.');
  if (id) {
    const chatRecord = chat.records.find((entry) => entry.id === id);
    if (!chatRecord) throw new Error('Chat is unavailable.');
    const project = chat.projects.find((entry) => entry.id === chatRecord.projectId);
    if (!project) throw new Error('Project is unavailable.');
    chatRecord.directory = project.workspaceRoot;
    chat.currentProjectId = project.id;
    activateChat(chat, chatRecord);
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
  const chatRecord = blankChat(project.workspaceRoot, project.id);
  chat.currentProjectId = project.id;
  activateChat(chat, chatRecord);
}

export function removeChat(chat, id) {
  if ((chat.run || chat.resumePending) && id === chat.current.id) {
    throw new Error('Stop the running turn before deleting this chat.');
  }
  const index = chat.records.findIndex((record) => record.id === id);
  if (index === -1) throw new Error('Chat is unavailable.');
  const [removed] = chat.records.splice(index, 1);
  chat.persist((store) => store.deleteChat(id));
  if (removed.id === chat.current.id) {
    chat.compaction = undefined;
    const project =
      chat.projects.find((entry) => entry.id === removed.projectId) ??
      chat.projects.find((entry) => entry.id === chat.currentProjectId) ??
      chat.projects[0] ??
      ensureDefaultProject(chat);
    const nextChat = chat.records.find((entry) => entry.projectId === project.id);
    const target = nextChat ?? blankChat(project.workspaceRoot, project.id);
    chat.currentProjectId = project.id;
    activateChat(chat, target);
  } else chat.emit();
}
