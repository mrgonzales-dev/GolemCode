import { statSync } from 'node:fs';
import { resolve } from 'node:path';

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
