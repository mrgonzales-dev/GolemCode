import {
  createDefaultLayout,
  createPane,
  findPane,
  findPaneByThread,
  firstPaneId,
  insertPane,
  mapPaneThread,
  normalizePaneSelection,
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
  const pane = findPane(layout.layout, paneId);
  return pane ? { pane } : null;
}

function inheritedPaneSelection(chat, pane) {
  if (pane.threadId) {
    const record = (chat.records ?? []).find(
      (entry) => entry.id === pane.threadId && !entry.parentId && entry.projectId === chat.currentProjectId,
    );
    return normalizePaneSelection(record?.selection);
  }
  return normalizePaneSelection(pane.selection);
}

function fallbackFocusedPane(layout) {
  return findPane(layout.layout, layout.focusedPaneId) ?? findPane(layout.layout, firstPaneId(layout.layout));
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

export function layoutFocusedThreadId(chat, projectId) {
  if (typeof projectId !== 'string' || !projectId) return null;
  const layout = ensureProjectLayout(chat, projectId);
  return fallbackFocusedPane(layout)?.threadId ?? null;
}

function activateLayoutPane(chat, pane, layout) {
  const previousDirectory = chat.current?.directory;
  layout.focusedPaneId = pane.id;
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

export function focusWorkspacePane(chat, paneId) {
  const layout = ensureProjectLayout(chat, chat.currentProjectId);
  const located = locatePane(layout, paneId);
  if (!located) throw new Error('Pane is unavailable.');
  const changedDirectory = activateLayoutPane(chat, located.pane, layout);
  persistLayout(chat, chat.currentProjectId, layout);
  emitActivation(chat, changedDirectory);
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
  const existingPane = findPaneByThread(layout.layout, record.id);
  if (existingPane) {
    const changedDirectory = activateLayoutPane(chat, existingPane, layout);
    persistLayout(chat, project.id, layout);
    emitActivation(chat, changedDirectory);
    return;
  }
  const focusedPane = fallbackFocusedPane(layout);
  const newPane = createPane(record.id);
  layout.layout = focusedPane ? (insertPane(layout.layout, focusedPane.id, newPane, 'horizontal') ?? newPane) : newPane;
  layout.focusedPaneId = newPane.id;
  const changedDirectory = activateLayoutPane(chat, newPane, layout);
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
  const inherited = inheritedPaneSelection(chat, located.pane);
  if (inherited) newPane.selection = inherited;
  const updated = insertPane(layout.layout, paneId, newPane, direction);
  if (!updated) throw new Error('Pane is unavailable.');
  layout.layout = updated;
  layout.focusedPaneId = newPane.id;
  persistLayoutAndEmit(chat, projectId);
}

export function setWorkspacePaneSelection(chat, paneId, selectionInput) {
  const projectId = chat.currentProjectId;
  const layout = ensureProjectLayout(chat, projectId);
  const located = locatePane(layout, paneId);
  if (!located || located.pane.type !== 'pane' || located.pane.threadId !== null) {
    throw new Error('Pane is unavailable.');
  }
  const { selection } = chat.resolveModel(selectionInput);
  located.pane.selection = selection;
  persistLayoutAndEmit(chat, projectId);
}

export function newThreadPane(chat) {
  const projectId = chat.currentProjectId;
  const layout = ensureProjectLayout(chat, projectId);
  const focusedPane = fallbackFocusedPane(layout);
  if (!focusedPane) throw new Error('Pane is unavailable.');
  const newPane = createPane(null);
  const updated = insertPane(layout.layout, focusedPane.id, newPane, 'horizontal');
  if (!updated) throw new Error('Pane is unavailable.');
  layout.layout = updated;
  layout.focusedPaneId = newPane.id;
  persistLayoutAndEmit(chat, projectId);
}

export function resetWorkspacePane(chat, paneId) {
  const projectId = chat.currentProjectId;
  const layout = ensureProjectLayout(chat, projectId);
  const located = locatePane(layout, paneId);
  if (!located) throw new Error('Pane is unavailable.');
  const replacement = createPane(null);
  const updated = replacePane(layout.layout, paneId, replacement);
  if (!updated) throw new Error('Pane is unavailable.');
  layout.layout = updated;
  layout.focusedPaneId = replacement.id;
  persistLayoutAndEmit(chat, projectId);
}

export function closeWorkspacePane(chat, paneId) {
  const projectId = chat.currentProjectId;
  const layout = ensureProjectLayout(chat, projectId);
  const located = locatePane(layout, paneId);
  if (!located) throw new Error('Pane is unavailable.');
  const remaining = removePane(layout.layout, located.pane.id);
  let changedDirectory = false;
  if (remaining) {
    layout.layout = remaining;
    let focusedPane = findPane(remaining, layout.focusedPaneId);
    if (!focusedPane) {
      layout.focusedPaneId = firstPaneId(remaining);
      focusedPane = findPane(remaining, layout.focusedPaneId);
    }
    if (focusedPane) {
      changedDirectory = activateLayoutPane(chat, focusedPane, layout);
    }
  } else {
    const replacement = createPane(null);
    layout.layout = replacement;
    layout.focusedPaneId = replacement.id;
  }
  persistLayout(chat, projectId, layout);
  emitActivation(chat, changedDirectory);
}

export function resizeWorkspaceSplit(chat, splitId, ratio) {
  const projectId = chat.currentProjectId;
  const layout = ensureProjectLayout(chat, projectId);
  const updated = updateSplitRatio(layout.layout, splitId, ratio);
  if (!updated) throw new Error('Split is unavailable.');
  layout.layout = updated;
  persistLayoutAndEmit(chat, projectId);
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
    const mapped = mapPaneThread(activeLayout.layout, input.paneId, record.id);
    if (mapped) activeLayout.layout = mapped;
    activeLayout.focusedPaneId = input.paneId;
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
      const pane = findPaneByThread(layout.layout, threadId);
      if (!pane) break;
      const remaining = removePane(layout.layout, pane.id);
      changed = true;
      if (remaining) {
        layout.layout = remaining;
        if (!findPane(remaining, layout.focusedPaneId)) layout.focusedPaneId = firstPaneId(remaining);
      } else {
        const replacement = createPane(null);
        layout.layout = replacement;
        layout.focusedPaneId = replacement.id;
      }
    }
    if (changed) persistLayout(chat, projectId, layout);
  }
}

export function forgetWorkspaceLayout(chat, projectId) {
  chat.workspaceLayouts?.delete(projectId);
}
