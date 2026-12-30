import {
  clampBrowserWidth,
  defaultBrowserState,
  normalizeBrowserState,
  normalizeBrowserUrl,
} from '../../shared/browser.js';

export function ensureBrowserState(chat, projectId) {
  if (typeof projectId !== 'string' || !projectId) return defaultBrowserState();
  const cached = chat.browserStates?.get(projectId);
  if (cached) return cached;
  let raw = null;
  if (chat.store && !chat.readOnlyRecords) raw = chat.store.getProjectBrowser(projectId);
  const state = normalizeBrowserState(raw);
  chat.browserStates?.set(projectId, state);
  return state;
}

export function browserSnapshot(chat) {
  const projectId = chat.currentProjectId;
  if (!projectId) return defaultBrowserState();
  return structuredClone(ensureBrowserState(chat, projectId));
}

export function updateBrowserState(chat, patch) {
  const projectId = chat.currentProjectId;
  if (!projectId) throw new Error('Project is unavailable.');
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('Browser state is unavailable.');
  }
  const current = ensureBrowserState(chat, projectId);
  const next = { ...current };
  if ('open' in patch) {
    if (typeof patch.open !== 'boolean') throw new Error('Browser state is unavailable.');
    next.open = patch.open;
  }
  if ('url' in patch) {
    if (typeof patch.url !== 'string') throw new Error('Unsupported browser address.');
    const raw = patch.url.trim();
    if (raw === '') next.url = '';
    else {
      const normalized = normalizeBrowserUrl(raw);
      if (!normalized) throw new Error('Unsupported browser address.');
      next.url = normalized;
    }
  }
  if ('width' in patch) next.width = clampBrowserWidth(patch.width);
  const normalized = normalizeBrowserState(next);
  if (
    normalized.open === current.open &&
    normalized.url === current.url &&
    normalized.width === current.width
  ) {
    return current;
  }
  chat.browserStates?.set(projectId, normalized);
  chat.persist((store) => store.saveProjectBrowser(projectId, normalized));
  chat.emit();
  return normalized;
}

export function forgetBrowserState(chat, projectId) {
  chat.browserStates?.delete(projectId);
}
