import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, extname, isAbsolute, resolve } from 'node:path';
import { imageMimeFromBytes } from '../shared/imageBytes.js';
import { toolImagePath } from '../shared/toolImages.js';
import { MAX_WORKSPACE_IMAGE_BYTES } from './workspaceImages.mjs';

const BROWSER_IMAGE_TYPES = {
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
};

export async function readToolImage(chat, { chatId, turnId, itemId } = {}) {
  if (!chatId || !turnId || !itemId) return null;
  const record = chat.agentById(chatId) ?? chat.targetRecord(chatId);
  const turn = record.turns.find((entry) => entry.id === turnId);
  const path = toolImagePath(turn?.items.find((entry) => entry.id === itemId));
  if (!path || (!isAbsolute(path) && !record.directory)) return null;
  const target = isAbsolute(path) ? path : resolve(record.directory, path);

  // This path comes from a completed read in the transcript, which can include temporary files.
  // The renderer can request a transcript item but cannot supply or override the path.
  const file = await open(target, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size === 0 || info.size > MAX_WORKSPACE_IMAGE_BYTES) return null;
    const bytes = new Uint8Array(info.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== info.size) return null;
    const content = bytes.subarray(0, length);
    const mime = imageMimeFromBytes(content) ?? BROWSER_IMAGE_TYPES[extname(path).toLowerCase()];
    return mime ? { name: basename(path), mime, bytes: content } : null;
  } finally {
    await file.close();
  }
}
