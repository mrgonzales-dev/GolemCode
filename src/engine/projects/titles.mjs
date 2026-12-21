import { basename } from 'node:path';

export const PROJECT_TITLE_MAX = 80;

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
