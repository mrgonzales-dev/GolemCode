import { dialog } from 'electron';
import { open } from 'node:fs/promises';
import { basename } from 'node:path';
import { MAX_FILE_BYTES, MAX_FILES } from '../engine/chat/attachments.mjs';

export async function pickFiles(window, limit) {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_FILES) throw new Error('Attach up to six files.');
  const result = await dialog.showOpenDialog(window, { properties: ['openFile', 'multiSelections'] });
  if (result.canceled) return [];
  if (result.filePaths.length > limit) throw new Error('Attach up to six files.');
  return Promise.all(
    result.filePaths.map(async (path) => {
      const file = await open(path, 'r');
      try {
        const stat = await file.stat();
        if (!stat.isFile()) throw new Error('Choose regular files.');
        if (stat.size > MAX_FILE_BYTES) throw new Error('Each file must be 5 MB or smaller.');
        const bytes = Buffer.alloc(MAX_FILE_BYTES + 1);
        let length = 0;
        while (length < bytes.length) {
          const { bytesRead } = await file.read(bytes, length, bytes.length - length);
          if (!bytesRead) break;
          length += bytesRead;
        }
        if (length > MAX_FILE_BYTES) throw new Error('Each file must be 5 MB or smaller.');
        return { name: basename(path), bytes: Uint8Array.from(bytes.subarray(0, length)) };
      } finally {
        await file.close();
      }
    }),
  );
}
