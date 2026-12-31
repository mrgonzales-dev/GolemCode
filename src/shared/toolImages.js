const IMAGE_EXTENSION = /\.(?:png|jpe?g|jfif|gif|webp|avif|bmp|ico|svg)$/i;

export function toolImagePath(item) {
  if (item?.kind !== 'tool' || item.name !== 'read' || item.status !== 'completed') return null;
  const path = typeof item.input === 'string' ? item.input : (item.input?.filePath ?? item.input?.path);
  if (typeof path !== 'string' || path.length > 4096 || path.includes('\0') || !IMAGE_EXTENSION.test(path)) {
    return null;
  }
  return path;
}
