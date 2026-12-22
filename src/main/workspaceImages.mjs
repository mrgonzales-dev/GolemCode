import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { imageMimeFromBytes } from '../shared/imageBytes.js';
import { resolveWorkspaceRoot, resolveWorkspaceTarget } from './workspacePaths.mjs';

export const MAX_WORKSPACE_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_PATH_LENGTH = 4096;
export const WORKSPACE_IMAGE_REQUIRED_MESSAGE = 'Image path is required.';
export const WORKSPACE_IMAGE_NOT_FOUND_MESSAGE = 'Image not found.';
export const WORKSPACE_IMAGE_NOT_FILE_MESSAGE = 'Only regular image files can be embedded.';
export const WORKSPACE_IMAGE_TOO_LARGE_MESSAGE = 'Image must be 10 MB or smaller.';
export const WORKSPACE_IMAGE_UNSUPPORTED_MESSAGE = 'Only PNG, JPEG, GIF, and WebP images can be embedded.';

export async function readWorkspaceImage(root, target, { maxBytes = MAX_WORKSPACE_IMAGE_BYTES } = {}) {
  if (
    typeof target !== 'string' ||
    !target.trim() ||
    target.length > MAX_PATH_LENGTH ||
    target.includes('\0')
  ) {
    throw new Error(WORKSPACE_IMAGE_REQUIRED_MESSAGE);
  }
  const realRoot = await resolveWorkspaceRoot(root);
  const { realTarget } = await resolveWorkspaceTarget(realRoot, target.trim(), WORKSPACE_IMAGE_NOT_FOUND_MESSAGE);
  let info;
  try {
    info = await stat(realTarget);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') throw new Error(WORKSPACE_IMAGE_NOT_FOUND_MESSAGE);
    throw error;
  }
  if (!info.isFile()) throw new Error(WORKSPACE_IMAGE_NOT_FILE_MESSAGE);
  if (info.size > maxBytes) throw new Error(WORKSPACE_IMAGE_TOO_LARGE_MESSAGE);
  const bytes = await readFile(realTarget);
  if (bytes.length > maxBytes) throw new Error(WORKSPACE_IMAGE_TOO_LARGE_MESSAGE);
  const mime = imageMimeFromBytes(bytes);
  if (!mime) throw new Error(WORKSPACE_IMAGE_UNSUPPORTED_MESSAGE);
  return { name: basename(realTarget), mime, bytes: Uint8Array.from(bytes) };
}
