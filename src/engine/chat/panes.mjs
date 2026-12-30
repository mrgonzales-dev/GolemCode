import {
  createDefaultLayout,
  createPane,
  findPane,
  findPaneByThread,
  firstPaneId,
  insertPane,
  normalizeProjectLayout,
} from '../../shared/workspaceLayout.js';

export function projectRootRecords(chat, projectId) {
  return (chat.records ?? []).filter((record) => record.projectId === projectId && !record.parentId);
}

function validThreadIds(chat, projectId) {
  return new Set(projectRootRecords(chat, projectId).map((record) => record.id));
}

function persistLayout(chat, projectId, layout) {
  if (!chat.store) return;
  chat.persist((store) => store.saveProjectLayout(projectId, layout));
}

export function ensureProjectLayout(chat, projectId) {
  chat.workspaceLayouts ??= new Map();
  const cached = chat.workspaceLayouts.get(projectId);
  if (cached) return cached;
  const threadIds = [...validThreadIds(chat, projectId)];
  let raw = null;
  if (chat.store && !chat.readOnlyRecords) raw = chat.store.getProjectLayout(projectId);
  let layout = raw ? normalizeProjectLayout(raw, { validThreadIds: threadIds }) : null;
  if (!layout) layout = createDefaultLayout(threadIds);
  chat.workspaceLayouts.set(projectId, layout);
  persistLayout(chat, projectId, layout);
  return layout;
}

export function layoutSnapshot(chat) {
  const layout = ensureProjectLayout(chat, chat.currentProjectId);
  return structuredClone(layout);
}

function activateLayoutPane(chat, tab, pane, layout) {
  const previousDirectory = chat.current?.directory;
  layout.activeTabId = tab.id;
  tab.focusedPaneId = pane.id;
  if (pane.threadId === null || pane.threadId === undefined) return false;
  const record = (chat.records ?? []).find(
    (entry) => entry.id === pane.threadId && !entry.parentId && entry.projectId === chat.currentProjectId,
  );
  if (!record) return false;
  const changedDirectory = record.directory !== previousDirectory;
  chat.selectedAgentId = null;
  chat.current = record;
  chat.persist((store) => {
    store.setCurrent(record.id);
    store.setCurrentProject(chat.currentProjectId);
  });
  return changedDirectory;
}

function emitActivation(chat, changedDirectory) {
  if (changedDirectory) chat.models = [];
  chat.emit();
  if (changedDirectory) void chat.refresh();
}

export function setActiveWorkspaceTab(chat, tabId) {
  const layout = ensureProjectLayout(chat, chat.currentProjectId);
  const tab = layout.tabs.find((entry) => entry.id === tabId);
  if (!tab) throw new Error('Tab is unavailable.');
  const focusedPane = findPane(tab.layout, tab.focusedPaneId) ?? findPane(tab.layout, firstPaneId(tab.layout));
  if (!focusedPane) throw new Error('Pane is unavailable.');
  const changedDirectory = activateLayoutPane(chat, tab, focusedPane, layout);
  persistLayout(chat, chat.currentProjectId, layout);
  emitActivation(chat, changedDirectory);
}

export function focusWorkspacePane(chat, paneId) {
  const layout = ensureProjectLayout(chat, chat.currentProjectId);
  for (const tab of layout.tabs) {
    const pane = findPane(tab.layout, paneId);
    if (!pane) continue;
    const changedDirectory = activateLayoutPane(chat, tab, pane, layout);
    persistLayout(chat, chat.currentProjectId, layout);
    emitActivation(chat, changedDirectory);
    return;
  }
  throw new Error('Pane is unavailable.');
}

export function openWorkspaceThread(chat, threadId) {
  const record = (chat.records ?? []).find((entry) => entry.id === threadId && !entry.parentId);
  if (!record) throw new Error('Chat is unavailable.');
  const project = (chat.projects ?? []).find((entry) => entry.id === record.projectId);
  if (!project) throw new Error('Project is unavailable.');
  if (chat.currentProjectId !== project.id) {
    chat.currentProjectId = project.id;
    chat.selectedAgentId = null;
  }
  const layout = ensureProjectLayout(chat, project.id);
  let targetTab = null;
  let existingPane = null;
  for (const tab of layout.tabs) {
    const pane = findPaneByThread(tab.layout, record.id);
    if (!pane) continue;
    targetTab = tab;
    existingPane = pane;
    break;
  }
  if (existingPane) {
    const changedDirectory = activateLayoutPane(chat, targetTab, existingPane, layout);
    persistLayout(chat, project.id, layout);
    emitActivation(chat, changedDirectory);
    return;
  }
  const activeTab = layout.tabs.find((tab) => tab.id === layout.activeTabId) ?? layout.tabs[0];
  const focusedPane =
    findPane(activeTab.layout, activeTab.focusedPaneId) ?? findPane(activeTab.layout, firstPaneId(activeTab.layout));
  const newPane = createPane(record.id);
  activeTab.layout = focusedPane
    ? (insertPane(activeTab.layout, focusedPane.id, newPane, 'horizontal') ?? newPane)
    : newPane;
  activeTab.focusedPaneId = newPane.id;
  const changedDirectory = activateLayoutPane(chat, activeTab, newPane, layout);
  persistLayout(chat, project.id, layout);
  emitActivation(chat, changedDirectory);
}

export function forgetWorkspaceLayout(chat, projectId) {
  chat.workspaceLayouts?.delete(projectId);
}
