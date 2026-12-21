import { randomUUID } from 'node:crypto';
import { basename, extname } from 'node:path';

export const MAX_FILES = 6;
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TEXT_BYTES = 128 * 1024;

const imageSignatures = {
  'image/png': (bytes) => bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  'image/jpeg': (bytes) => bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255,
  'image/gif': (bytes) => /^GIF8[79]a/.test(bytes.subarray(0, 6).toString()),
  'image/webp': (bytes) => bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP',
};

export function prepareAttachments(attachments, supportsImages) {
  if (!Array.isArray(attachments) || attachments.length > MAX_FILES) throw new Error('Attach up to six files.');
  const files = [];
  const names = [];
  const media = [];
  const notes = [];
  let textBytes = 0;
  for (const attachment of attachments) {
    const name = basename(String(attachment.name)).slice(0, 200);
    const bytes = Buffer.from(attachment.bytes);
    if (bytes.length > MAX_FILE_BYTES) throw new Error('Each image must be 5 MB or smaller.');
    names.push(name);
    const mime = Object.keys(imageSignatures).find((type) => imageSignatures[type](bytes));
    if (mime) {
      if (!supportsImages) throw new Error('This model does not accept images. Choose a vision-capable model.');
      files.push({ name, uri: 'data:' + mime + ';base64,' + bytes.toString('base64') });
      media.push({ id: randomUUID(), name, mime, bytes: Uint8Array.from(bytes) });
      continue;
    }
    if (/^\.(png|jpe?g|gif|webp|svg)$/i.test(extname(name))) throw new Error(name + ' is not a supported image.');
    textBytes += bytes.length;
    if (textBytes > MAX_TEXT_BYTES) throw new Error('Attached text files must total 128 KB or less.');
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new Error(name + ' is not a UTF-8 text file or supported image.');
    }
    if (text.includes('\0')) throw new Error(name + ' is not a UTF-8 text file or supported image.');
    notes.push({ name, text });
  }
  return {
    files,
    names,
    media,
    context: notes.length ? 'Attached text files (JSON):\n' + JSON.stringify(notes) : '',
  };
}
