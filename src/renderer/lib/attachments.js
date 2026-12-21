const IMAGE_SIGNATURES = {
  'image/png': (bytes) =>
    bytes.length >= 8 &&
    bytes[0] === 137 &&
    bytes[1] === 80 &&
    bytes[2] === 78 &&
    bytes[3] === 71 &&
    bytes[4] === 13 &&
    bytes[5] === 10 &&
    bytes[6] === 26 &&
    bytes[7] === 10,
  'image/jpeg': (bytes) => bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255,
  'image/gif': (bytes) =>
    bytes.length >= 6 &&
    bytes[0] === 71 &&
    bytes[1] === 73 &&
    bytes[2] === 70 &&
    bytes[3] === 56 &&
    (bytes[4] === 55 || bytes[4] === 57) &&
    bytes[5] === 97,
  'image/webp': (bytes) =>
    bytes.length >= 12 &&
    bytes[0] === 82 &&
    bytes[1] === 73 &&
    bytes[2] === 70 &&
    bytes[3] === 70 &&
    bytes[8] === 87 &&
    bytes[9] === 69 &&
    bytes[10] === 66 &&
    bytes[11] === 80,
};

export function asBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (Array.isArray(value)) return Uint8Array.from(value);
  if (value && Array.isArray(value.data)) return Uint8Array.from(value.data);
  return new Uint8Array(0);
}

export function imageMimeFromBytes(value) {
  const bytes = asBytes(value);
  return Object.keys(IMAGE_SIGNATURES).find((mime) => IMAGE_SIGNATURES[mime](bytes)) ?? null;
}

export function bytesToBase64(value) {
  const bytes = asBytes(value);
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

export function bytesDataUrl(value, mime) {
  return 'data:' + mime + ';base64,' + bytesToBase64(value);
}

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
