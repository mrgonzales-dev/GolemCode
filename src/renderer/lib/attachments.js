import { bytesDataUrl, imageMimeFromBytes } from '../../shared/imageBytes.js';

export { asBytes, bytesDataUrl, bytesToBase64, imageMimeFromBytes } from '../../shared/imageBytes.js';

const previewCache = new WeakMap();

export function attachmentDataUrl(file) {
  if (!file || typeof file !== 'object') return null;
  if (previewCache.has(file)) return previewCache.get(file);
  const mime = file.mime ?? imageMimeFromBytes(file.bytes);
  const url = mime && file.bytes ? bytesDataUrl(file.bytes, mime) : null;
  previewCache.set(file, url);
  return url;
}

export function localAttachmentMedia(attachments = []) {
  const images = [];
  const files = [];
  attachments.forEach((file, index) => {
    const src = attachmentDataUrl(file);
    if (src) images.push({ key: file.id ?? file.name + ':' + index, name: file.name, src });
    else files.push(file.name);
  });
  return { images, files };
}

export function splitNamedFiles(names = [], images = []) {
  const remaining = images.map((image) => image.name);
  const files = [];
  for (const name of names) {
    const index = remaining.indexOf(name);
    if (index === -1) files.push(name);
    else remaining.splice(index, 1);
  }
  return files;
}
