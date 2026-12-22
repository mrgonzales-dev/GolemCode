export function bindLocalImageLoad(img, src, { isActive = () => true, onLoad, onError } = {}) {
  const cleanup = () => {
    img.removeEventListener('load', handleLoad);
    img.removeEventListener('error', handleError);
  };
  const handleLoad = () => {
    cleanup();
    if (!isActive() || !img.isConnected) return;
    img.dataset.loaded = 'true';
    onLoad?.();
  };
  const handleError = (event) => {
    cleanup();
    if (!isActive() || !img.isConnected) return;
    event?.preventDefault?.();
    onError?.();
  };
  img.addEventListener('load', handleLoad);
  img.addEventListener('error', handleError);
  img.src = src;
}
