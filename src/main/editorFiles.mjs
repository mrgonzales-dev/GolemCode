import { randomUUID } from 'node:crypto';
import { chmod, readFile, readdir, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const MAX_EDITOR_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_EDITOR_DIRECTORY_ENTRIES = 500;
export const EDITOR_IGNORED_NAMES = ['.git', 'node_modules', 'dist', 'out'];
export const EDITOR_CONFLICT_MESSAGE = 'This file changed on disk since you opened it.';
export const EDITOR_OUTSIDE_MESSAGE = 'That path is outside this project.';

const PROJECT_UNAVAILABLE_MESSAGE = 'Project folder is unavailable.';
const FILE_NOT_FOUND_MESSAGE = 'File not found.';
const DIRECTORY_NOT_FOUND_MESSAGE = 'Directory not found.';
const NOT_A_DIRECTORY_MESSAGE = 'Not a directory.';
const NOT_A_REGULAR_FILE_MESSAGE = 'Only regular files can be opened.';
const FILE_TOO_LARGE_MESSAGE = 'This file is too large to save.';
const NO_PROJECT_MESSAGE = 'Open a project first.';

function isInsideRoot(realRoot, candidate) {
  const relative = path.relative(realRoot, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function toRelativePath(realRoot, realTarget) {
  const relative = path.relative(realRoot, realTarget);
  return relative === '.' ? '' : relative.split(path.sep).join('/');
}

async function resolveRealRoot(root) {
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

async function resolveTarget(realRoot, target, missingMessage) {
  if (typeof target !== 'string') throw new Error(missingMessage);
  const candidate = path.resolve(realRoot, target);
  if (!isInsideRoot(realRoot, candidate)) throw new Error(EDITOR_OUTSIDE_MESSAGE);
  let realTarget;
  try {
    realTarget = await realpath(candidate);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') throw new Error(missingMessage);
    throw error;
  }
  if (!isInsideRoot(realRoot, realTarget)) throw new Error(EDITOR_OUTSIDE_MESSAGE);
  return { realTarget, relativePath: toRelativePath(realRoot, realTarget) };
}

function isBinary(bytes) {
  if (bytes.includes(0)) return true;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return false;
  } catch {
    return true;
  }
}

function compareEntries(left, right) {
  if (left.kind !== right.kind) return left.kind === 'directory' ? -1 : 1;
  const leftName = left.name.toLowerCase();
  const rightName = right.name.toLowerCase();
  if (leftName < rightName) return -1;
  if (leftName > rightName) return 1;
  if (left.name < right.name) return -1;
  if (left.name > right.name) return 1;
  return 0;
}

export function currentWorkspaceRoot(chat) {
  const projects =
    typeof chat?.listProjects === 'function' ? chat.listProjects() : Array.isArray(chat?.projects) ? chat.projects : [];
  const project = Array.isArray(projects) ? projects.find((entry) => entry?.id === chat?.currentProjectId) : undefined;
  const candidates = [project?.workspaceRoot, chat?.current?.directory, chat?.defaultDirectory];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate;
  }
  throw new Error(NO_PROJECT_MESSAGE);
}

export async function readEditorFile(root, target) {
  const realRoot = await resolveRealRoot(root);
  const { realTarget, relativePath } = await resolveTarget(realRoot, target, FILE_NOT_FOUND_MESSAGE);
  const info = await stat(realTarget);
  if (!info.isFile()) throw new Error(NOT_A_REGULAR_FILE_MESSAGE);
  if (info.size > MAX_EDITOR_FILE_BYTES) {
    return { path: relativePath, kind: 'large', content: null, size: info.size, mtimeMs: info.mtimeMs };
  }
  const bytes = await readFile(realTarget);
  if (bytes.length > MAX_EDITOR_FILE_BYTES) {
    return { path: relativePath, kind: 'large', content: null, size: bytes.length, mtimeMs: info.mtimeMs };
  }
  if (isBinary(bytes)) {
    return { path: relativePath, kind: 'binary', content: null, size: info.size, mtimeMs: info.mtimeMs };
  }
  return {
    path: relativePath,
    kind: 'text',
    content: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    size: info.size,
    mtimeMs: info.mtimeMs,
  };
}

export async function writeEditorFile(root, target, content, { expectedMtimeMs = null } = {}) {
  if (typeof content !== 'string') throw new Error(FILE_TOO_LARGE_MESSAGE);
  if (Buffer.byteLength(content, 'utf8') > MAX_EDITOR_FILE_BYTES) throw new Error(FILE_TOO_LARGE_MESSAGE);
  const realRoot = await resolveRealRoot(root);
  const { realTarget, relativePath } = await resolveTarget(realRoot, target, FILE_NOT_FOUND_MESSAGE);
  const info = await stat(realTarget);
  if (!info.isFile()) throw new Error(NOT_A_REGULAR_FILE_MESSAGE);
  if (expectedMtimeMs !== null && info.mtimeMs !== expectedMtimeMs) {
    throw new Error(EDITOR_CONFLICT_MESSAGE);
  }
  const directory = path.dirname(realTarget);
  const tempPath = path.join(directory, `.${path.basename(realTarget)}.${randomUUID()}.tmp`);
  const mode = info.mode & 0o777;
  try {
    await writeFile(tempPath, content, { encoding: 'utf8', mode, flag: 'wx' });
    await chmod(tempPath, mode);
    await rename(tempPath, realTarget);
  } catch (error) {
    await unlink(tempPath).catch(() => {});
    throw error;
  }
  const next = await stat(realTarget);
  return { path: relativePath, size: next.size, mtimeMs: next.mtimeMs };
}

export async function listEditorDirectory(root, target = '') {
  const realRoot = await resolveRealRoot(root);
  if (typeof target !== 'string') throw new Error(DIRECTORY_NOT_FOUND_MESSAGE);
  const candidate = path.resolve(realRoot, target);
  if (!isInsideRoot(realRoot, candidate)) throw new Error(EDITOR_OUTSIDE_MESSAGE);
  let realTarget;
  try {
    realTarget = await realpath(candidate);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') throw new Error(DIRECTORY_NOT_FOUND_MESSAGE);
    throw error;
  }
  if (!isInsideRoot(realRoot, realTarget)) throw new Error(EDITOR_OUTSIDE_MESSAGE);
  const info = await stat(realTarget);
  if (!info.isDirectory()) throw new Error(NOT_A_DIRECTORY_MESSAGE);
  const relativePath = toRelativePath(realRoot, realTarget);
  const dirents = await readdir(realTarget, { withFileTypes: true });
  const entries = dirents
    .filter((entry) => !EDITOR_IGNORED_NAMES.includes(entry.name))
    .filter((entry) => entry.isDirectory() || entry.isFile())
    .map((entry) => ({
      name: entry.name,
      path: relativePath ? `${relativePath}/${entry.name}` : entry.name,
      kind: entry.isDirectory() ? 'directory' : 'file',
    }))
    .sort(compareEntries);
  const truncated = entries.length > MAX_EDITOR_DIRECTORY_ENTRIES;
  return { path: relativePath, entries: entries.slice(0, MAX_EDITOR_DIRECTORY_ENTRIES), truncated };
}
