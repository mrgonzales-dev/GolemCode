import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  attachmentDataUrl,
  bytesDataUrl,
  bytesToBase64,
  imageMimeFromBytes,
  localAttachmentMedia,
  splitNamedFiles,
} from '../src/renderer/lib/attachments.js';

const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
const jpeg = Uint8Array.from([255, 216, 255, 224, 0, 16]);
const gif = Uint8Array.from(Buffer.from('GIF89a', 'ascii'));
const webp = Uint8Array.from(Buffer.from('RIFF0000WEBP', 'ascii'));

test('imageMimeFromBytes recognizes supported image signatures', () => {
  assert.equal(imageMimeFromBytes(png), 'image/png');
  assert.equal(imageMimeFromBytes(jpeg), 'image/jpeg');
  assert.equal(imageMimeFromBytes(gif), 'image/gif');
  assert.equal(imageMimeFromBytes(webp), 'image/webp');
  assert.equal(imageMimeFromBytes(Uint8Array.from(Buffer.from('plain text'))), null);
  assert.equal(imageMimeFromBytes(null), null);
});

test('bytesDataUrl builds a data URL and attachmentDataUrl caches per file', () => {
  const base64 = bytesToBase64(png);
  assert.equal(base64, Buffer.from(png).toString('base64'));
  assert.equal(bytesDataUrl(png, 'image/png'), 'data:image/png;base64,' + base64);
  const file = { name: 'shot.png', bytes: png.subarray() };
  assert.equal(attachmentDataUrl(file), 'data:image/png;base64,' + base64);
  assert.equal(attachmentDataUrl(file), 'data:image/png;base64,' + base64);
  assert.equal(attachmentDataUrl({ name: 'notes.txt', bytes: new TextEncoder().encode('hi') }), null);
});

test('localAttachmentMedia separates image previews from file names', () => {
  const { images, files } = localAttachmentMedia([
    { id: 'a', name: 'shot.png', bytes: png },
    { id: 'b', name: 'notes.txt', bytes: new TextEncoder().encode('hi') },
    { name: 'photo.jpg', bytes: jpeg },
  ]);
  assert.equal(images.length, 2);
  assert.deepEqual(
    images.map((image) => image.name),
    ['shot.png', 'photo.jpg'],
  );
  assert.match(images[0].src, /^data:image\/png;base64,/);
  assert.deepEqual(files, ['notes.txt']);
});

test('splitNamedFiles removes one name per image and keeps other attachments', () => {
  assert.deepEqual(
    splitNamedFiles(['shot.png', 'notes.txt', 'shot.png'], [{ name: 'shot.png' }, { name: 'shot.png' }]),
    ['notes.txt'],
  );
  assert.deepEqual(splitNamedFiles(['notes.txt'], []), ['notes.txt']);
  assert.deepEqual(splitNamedFiles([], [{ name: 'shot.png' }]), []);
});
