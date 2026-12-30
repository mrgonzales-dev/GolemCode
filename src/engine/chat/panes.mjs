import {
  MAX_TAB_TITLE,
  createDefaultLayout,
  createPane,
  findPane,
  findPaneByThread,
  firstPaneId,
  insertPane,
  mapPaneThread,
  normalizeProjectLayout,
  removePane,
  replacePane,
  updateSplitRatio,
} from '../../shared/workspaceLayout.js';
import { blankChat } from './state.mjs';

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

function persistLayoutAndEmit(chat, projectId) {
  const layout = ensureProjectLayout(chat, projectId);
  chat.workspaceLayouts.set(projectId, layout);
  persistLayout(chat, projectId, layout);
  chat.emit();
}

function locatePane(layout, paneId) {
  for (const [index, tab] of layout.tabs.entries()) {
    const pane = findPane(tab.layout, paneId);
    if (pane) return { index, tab, pane };
  }
  return null;
}

function locateTab(layout, tabId) {
  const index = layout.tabs.findIndex((tab) => tab.id === tabId);
  return index === -1 ? null : { index, tab: layout.tabs[index] };
}

function fallbackFocusedPane(tab) {
  return findPane(tab.layout, tab.focusedPaneId) ?? findPane(tab.layout, firstPaneId(tab.layout));
}

function resetTabToPlaceholder(tab, layout) {
  const replacement = createPane(null);
  tab.layout = replacement;
  tab.focusedPaneId = replacement.id;
  tab.title = '';
  layout.activeTabId = tab.id;
  return replacement;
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

export function splitWorkspacePane(chat, paneId, direction) {
  if (direction !== 'horizontal' && direction !== 'vertical') {
    throw new Error('Choose a valid split direction.');
  }
  const projectId = chat.currentProjectId;
  const layout = ensureProjectLayout(chat, projectId);
  const located = locatePane(layout, paneId);
  if (!located) throw new Error('Pane is unavailable.');
  const newPane = createPane(null);
  const updated = insertPane(located.tab.layout, paneId, newPane, direction);
  if (!updated) throw new Error('Pane is unavailable.');
  located.tab.layout = updated;
  located.tab.focusedPaneId = newPane.id;
  persistLayoutAndEmit(chat, projectId);
}

export function newThreadPane(chat) {
  const projectId = chat.currentProjectId;
  const layout = ensureProjectLayout(chat, projectId);
  const activeTab = layout.tabs.find((tab) => tab.id === layout.activeTabId) ?? layout.tabs[0];
  const focusedPane = activeTab ? fallbackFocusedPane(activeTab) : null;
  if (!activeTab || !focusedPane) throw new Error('Pane is unavailable.');
  const newPane = createPane(null);
  const updated = insertPane(activeTab.layout, focusedPane.id, newPane, 'horizontal');
  if (!updated) throw new Error('Pane is unavailable.');
  activeTab.layout = updated;
  activeTab.focusedPaneId = newPane.id;
  layout.activeTabId = activeTab.id;
  persistLayoutAndEmit(chat, projectId);
}

export function newWorkspaceTab(chat) {
  const projectId = chat.currentProjectId;
  const layout = ensureProjectLayout(chat, projectId);
  const pane = createPane(null);
  const tab = { id: globalThis.crypto.randomUUID(), title: '', focusedPaneId: pane.id, layout: pane };
  layout.tabs.push(tab);
  layout.activeTabId = tab.id;
  persistLayoutAndEmit(chat, projectId);
}

export function resetWorkspacePane(chat, paneId) {
  const projectId = chat.currentProjectId;
  const layout = ensureProjectLayout(chat, projectId);
  const located = locatePane(layout, paneId);
  if (!located) throw new Error('Pane is unavailable.');
  const replacement = createPane(null);
  const updated = replacePane(located.tab.layout, paneId, replacement);
  if (!updated) throw new Error('Pane is unavailable.');
  located.tab.layout = updated;
  located.tab.focusedPaneId = replacement.id;
  persistLayoutAndEmit(chat, projectId);
}

export function closeWorkspacePane(chat, paneId) {
  const projectId = chat.currentProjectId;
  const layout = ensureProjectLayout(chat, projectId);
  const located = locatePane(layout, paneId);
  if (!located) throw new Error('Pane is unavailable.');
  const { index, tab, pane } = located;
  const active = layout.activeTabId === tab.id;
  const remaining = removePane(tab.layout, pane.id);
  let changedDirectory = false;
  if (remaining) {
    tab.layout = remaining;
    let focusedPane = findPane(remaining, tab.focusedPaneId);
    if (!focusedPane) {
      tab.focusedPaneId = firstPaneId(remaining);
      focusedPane = findPane(remaining, tab.focusedPaneId);
    }
    if (active && focusedPane) {
      changedDirectory = activateLayoutPane(chat, tab, focusedPane, layout);
    }
  } else if (layout.tabs.length > 1) {
    layout.tabs.splice(index, 1);
    const neighbor = layout.tabs[Math.min(index, layout.tabs.length - 1)];
    const focusedPane = fallbackFocusedPane(neighbor);
    if (!focusedPane) throw new Error('Pane is unavailable.');
    changedDirectory = activateLayoutPane(chat, neighbor, focusedPane, layout);
  } else {
    resetTabToPlaceholder(tab, layout);
  }
  persistLayout(chat, projectId, layout);
  emitActivation(chat, changedDirectory);
}

export function closeWorkspaceTab(chat, tabId) {
  const projectId = chat.currentProjectId;
  const layout = ensureProjectLayout(chat, projectId);
  const located = locateTab(layout, tabId);
  if (!located) throw new Error('Tab is unavailable.');
  const { index, tab } = located;
  let changedDirectory = false;
  if (layout.tabs.length === 1) {
    resetTabToPlaceholder(tab, layout);
  } else {
    const wasActive = layout.activeTabId === tab.id;
    layout.tabs.splice(index, 1);
    if (wasActive) {
      const neighbor = layout.tabs[Math.min(index, layout.tabs.length - 1)];
      const focusedPane = fallbackFocusedPane(neighbor);
      if (!focusedPane) throw new Error('Pane is unavailable.');
      changedDirectory = activateLayoutPane(chat, neighbor, focusedPane, layout);
    }
  }
  persistLayout(chat, projectId, layout);
  emitActivation(chat, changedDirectory);
}

export function renameWorkspaceTab(chat, tabId, title) {
  const projectId = chat.currentProjectId;
  const layout = ensureProjectLayout(chat, projectId);
  const located = locateTab(layout, tabId);
  if (!located) throw new Error('Tab is unavailable.');
  const clean = String(title ?? '')
    .trim()
    .replace(/\s+/g, ' ');
  if (clean.length > MAX_TAB_TITLE) throw new Error('Name the tab in under 60 characters.');
  located.tab.title = clean;
  persistLayoutAndEmit(chat, projectId);
}

export function resizeWorkspaceSplit(chat, splitId, ratio) {
  const projectId = chat.currentProjectId;
  const layout = ensureProjectLayout(chat, projectId);
  for (const tab of layout.tabs) {
    const updated = updateSplitRatio(tab.layout, splitId, ratio);
    if (!updated) continue;
    tab.layout = updated;
    persistLayoutAndEmit(chat, projectId);
    return;
  }
  throw new Error('Split is unavailable.');
}

export async function sendNewThread(chat, input) {
  const project = (chat.projects ?? []).find((entry) => entry.id === input?.projectId);
  if (!project) throw new Error('Project is unavailable.');
  const layout = ensureProjectLayout(chat, project.id);
  const located = locatePane(layout, input?.paneId);
  if (!located || located.pane.type !== 'pane' || located.pane.threadId !== null) {
    throw new Error('Pane is unavailable.');
  }
  const pending = (chat.pendingNewThreadPanes ??= new Set());
  const key = `${project.id}:${located.pane.id}`;
  if (pending.has(key)) throw new Error('Pane is unavailable.');
  const prepared = chat.resolveMessage({
    text: input?.text,
    attachments: input?.attachments ?? [],
    model: input?.model,
  });
  pending.add(key);
  const previousProjectId = chat.currentProjectId;
  const previousSelectedAgentId = chat.selectedAgentId;
  const previousDirectory = chat.current?.directory;
  const switchedProject = chat.currentProjectId !== project.id;
  if (switchedProject) {
    chat.currentProjectId = project.id;
    chat.selectedAgentId = null;
  }
  const record = blankChat(project.workspaceRoot, project.id);
  try {
    await chat.startTurn(prepared, record);
  } catch (error) {
    if (!chat.records.some((entry) => entry.id === record.id)) {
      chat.persist((store) => store.deleteChat(record.id));
      void Promise.resolve(chat.removeProviderThreads?.(record)).catch(() => {});
    }
    if (switchedProject) {
      chat.currentProjectId = previousProjectId;
      chat.selectedAgentId = previousSelectedAgentId;
      chat.emit();
    }
    throw error;
  } finally {
    pending.delete(key);
  }
  const activeLayout = ensureProjectLayout(chat, project.id);
  const target = locatePane(activeLayout, input.paneId);
  if (target && target.pane.threadId === null) {
    const mapped = mapPaneThread(target.tab.layout, input.paneId, record.id);
    if (mapped) target.tab.layout = mapped;
    target.tab.focusedPaneId = input.paneId;
    activeLayout.activeTabId = target.tab.id;
  }
  chat.selectedAgentId = null;
  chat.current = record;
  chat.currentProjectId = project.id;
  chat.persist((store) => {
    store.setCurrent(record.id);
    store.setCurrentProject(project.id);
  });
  const changedDirectory = record.directory !== previousDirectory;
  chat.workspaceLayouts.set(project.id, activeLayout);
  persistLayout(chat, project.id, activeLayout);
  emitActivation(chat, changedDirectory);
  return { chatId: record.id };
}

export function pruneThreadFromLayouts(chat, threadId) {
  if (!threadId) return;
  chat.workspaceLayouts ??= new Map();
  if (chat.currentProjectId) ensureProjectLayout(chat, chat.currentProjectId);
  for (const [projectId, layout] of chat.workspaceLayouts) {
    let changed = false;
    for (;;) {
      const index = layout.tabs.findIndex((tab) => findPaneByThread(tab.layout, threadId));
      if (index === -1) break;
      const tab = layout.tabs[index];
      const pane = findPaneByThread(tab.layout, threadId);
      const remaining = removePane(tab.layout, pane.id);
      changed = true;
      if (remaining) {
        tab.layout = remaining;
        if (!findPane(remaining, tab.focusedPaneId)) tab.focusedPaneId = firstPaneId(remaining);
      } else if (layout.tabs.length > 1) {
        layout.tabs.splice(index, 1);
        if (layout.activeTabId === tab.id) {
          const neighbor = layout.tabs[Math.min(index, layout.tabs.length - 1)];
          const focusedPane = fallbackFocusedPane(neighbor);
          if (focusedPane) neighbor.focusedPaneId = focusedPane.id;
          layout.activeTabId = neighbor.id;
        }
      } else {
        resetTabToPlaceholder(tab, layout);
      }
    }
    if (changed) persistLayout(chat, projectId, layout);
  }
}

export function forgetWorkspaceLayout(chat, projectId) {
  chat.workspaceLayouts?.delete(projectId);
}
