import { statSync } from 'node:fs';
import { basename, resolve } from 'node:path';

export const PROJECT_TITLE_MAX = 80;

const MISSING_FOLDER = 'Choose an existing folder for the project.';

export function normalizeWorkspaceRoot(value, { mustExist = false } = {}) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw new Error(MISSING_FOLDER);
  const root = resolve(raw);
  if (mustExist) {
    let stat;
    try {
      stat = statSync(root);
    } catch {
      throw new Error(MISSING_FOLDER);
    }
    if (!stat.isDirectory()) throw new Error(MISSING_FOLDER);
  }
  return root;
}

export function workspaceKey(value) {
  const root = normalizeWorkspaceRoot(value);
  return process.platform === 'win32' ? root.toLowerCase() : root;
}

export function sameWorkspaceRoot(a, b) {
  return workspaceKey(a) === workspaceKey(b);
}

export function defaultProjectTitle(workspaceRoot) {
  const raw = typeof workspaceRoot === 'string' ? workspaceRoot : '';
  const candidate = basename(raw) || raw || 'Workspace';
  const title = candidate.replace(/\s+/g, ' ').trim().slice(0, PROJECT_TITLE_MAX).trim();
  return title || 'Workspace';
}

export function normalizeProjectTitle(value) {
  const title = String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!title || title.length > PROJECT_TITLE_MAX) {
    throw new Error('Name the project in under 80 characters.');
  }
  return title;
}
