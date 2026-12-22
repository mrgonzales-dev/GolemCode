import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';

export const PROJECT_UNAVAILABLE_MESSAGE = 'Project folder is unavailable.';
export const OUTSIDE_PROJECT_MESSAGE = 'That path is outside this project.';

export function isInsideRoot(realRoot, candidate) {
  const relative = path.relative(realRoot, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

export function toRelativePath(realRoot, realTarget) {
  const relative = path.relative(realRoot, realTarget);
  return relative === '.' ? '' : relative.split(path.sep).join('/');
}

export async function resolveWorkspaceRoot(root) {
  if (typeof root !== 'string' || !root.trim()) throw new Error(PROJECT_UNAVAILABLE_MESSAGE);
  try {
    const realRoot = await realpath(root);
    const info = await stat(realRoot);
    if (!info.isDirectory()) throw new Error(PROJECT_UNAVAILABLE_MESSAGE);
    return realRoot;
  } catch (error) {
    if (error?.message === PROJECT_UNAVAILABLE_MESSAGE) throw error;
    throw new Error(PROJECT_UNAVAILABLE_MESSAGE);
  }
}

export async function resolveWorkspaceTarget(realRoot, target, missingMessage) {
  if (typeof target !== 'string') throw new Error(missingMessage);
  const candidate = path.resolve(realRoot, target);
  if (!isInsideRoot(realRoot, candidate)) throw new Error(OUTSIDE_PROJECT_MESSAGE);
  let realTarget;
  try {
    realTarget = await realpath(candidate);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') throw new Error(missingMessage);
    throw error;
  }
  if (!isInsideRoot(realRoot, realTarget)) throw new Error(OUTSIDE_PROJECT_MESSAGE);
  return { realTarget, relativePath: toRelativePath(realRoot, realTarget) };
}
