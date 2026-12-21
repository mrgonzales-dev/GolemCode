import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, FileText, Image as ImageIcon, X } from 'lucide-react';
import { attachmentDataUrl, bytesDataUrl } from '../lib/attachments.js';
import { IconButton } from './IconButton.jsx';

const api = window.golem;
const storedUris = new Map();
const storedLoads = new Map();

function loadStoredUri(id) {
  if (storedUris.has(id)) return Promise.resolve(storedUris.get(id));
  let pending = storedLoads.get(id);
  if (!pending) {
    pending = api
      .media(id)
      .then((media) => {
        const uri = media?.mime && media?.bytes ? bytesDataUrl(media.bytes, media.mime) : null;
        if (uri) storedUris.set(id, uri);
        storedLoads.delete(id);
        return uri;
      })
      .catch((error) => {
        storedLoads.delete(id);
        throw error;
      });
    storedLoads.set(id, pending);
  }
  return pending;
}

function useAttachmentSrc(image) {
  const local = image?.src ?? null;
  const id = image?.id ?? null;
  const [loaded, setLoaded] = useState(() => ({ id, src: id ? (storedUris.get(id) ?? null) : null }));
  useEffect(() => {
    if (local || !id || storedUris.has(id)) return undefined;
    let active = true;
    loadStoredUri(id)
      .then((uri) => {
        if (active) setLoaded({ id, src: uri });
      })
      .catch(() => {
        if (active) setLoaded({ id, src: null });
      });
    return () => {
      active = false;
    };
  }, [id, local]);
  if (local) return local;
  return (id ? (storedUris.get(id) ?? null) : null) ?? (loaded.id === id ? loaded.src : null);
}

export function ImagePreviewDialog({ images, index = 0, onClose }) {
  const [current, setCurrent] = useState(index);
  const count = images.length;
  const safeIndex = count ? ((current % count) + count) % count : 0;
  const image = images[safeIndex];
  const src = useAttachmentSrc(image);
  const closeButton = useRef(null);

  useEffect(() => {
    const root = document.getElementById('root');
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (root) root.inert = true;
    closeButton.current?.focus();
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      } else if (event.key === 'ArrowLeft' && count > 1) {
        event.preventDefault();
        setCurrent((value) => (value - 1 + count) % count);
      } else if (event.key === 'ArrowRight' && count > 1) {
        event.preventDefault();
        setCurrent((value) => (value + 1) % count);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (root) root.inert = false;
      opener?.focus?.();
    };
  }, [count, onClose]);

  if (!image) return null;
  return createPortal(
    <div
      className="image-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={image.name}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <header className="image-lightbox-bar">
        <span className="image-lightbox-name" title={image.name}>
          {image.name}
        </span>
        {count > 1 && (
          <span className="image-lightbox-count">
            {safeIndex + 1} / {count}
          </span>
        )}
        <button
          ref={closeButton}
          type="button"
          className="image-lightbox-close"
          aria-label="Close image preview"
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </header>
      <div
        className="image-lightbox-stage"
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        {count > 1 && (
          <button
            type="button"
            className="image-lightbox-nav prev"
            aria-label="Previous image"
            onClick={() => setCurrent((value) => (value - 1 + count) % count)}
          >
            <ChevronLeft size={20} />
          </button>
        )}
        {src ? (
          <img className="image-lightbox-image" src={src} alt={image.name} />
        ) : (
          <span className="image-lightbox-loading" role="img" aria-label={image.name}>
            <ImageIcon size={24} />
          </span>
        )}
        {count > 1 && (
          <button
            type="button"
            className="image-lightbox-nav next"
            aria-label="Next image"
            onClick={() => setCurrent((value) => (value + 1) % count)}
          >
            <ChevronRight size={20} />
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}

function MessageImage({ image, onOpen }) {
  const src = useAttachmentSrc(image);
  return (
    <button
      type="button"
      className="message-image"
      aria-label={'Preview ' + image.name}
      title={image.name}
      disabled={!src}
      onClick={onOpen}
    >
      {src ? (
        <img src={src} alt={image.name} loading="lazy" decoding="async" />
      ) : (
        <span className="message-image-fallback" role="img" aria-label={image.name}>
          <ImageIcon size={16} aria-hidden="true" />
        </span>
      )}
    </button>
  );
}

export function MessageFiles({ files = [] }) {
  if (!files.length) return null;
  return (
    <div className="message-files">
      {files.map((file, index) => (
        <span key={file + ':' + index}>
          <FileText size={13} aria-hidden="true" />
          {file}
        </span>
      ))}
    </div>
  );
}

export function MessageAttachments({ images = [], files = [], compact = false }) {
  const [preview, setPreview] = useState(null);
  const items = images.map((image, index) => ({
    ...image,
    key: image.key ?? image.id ?? image.name + ':' + index,
  }));
  if (!items.length && !files.length) return null;
  return (
    <>
      {items.length > 0 && (
        <div
          className={
            'message-images' +
            (compact ? ' compact' : '') +
            (items.length === 1 ? ' single' : '') +
            (items.length > 1 ? ' grid' : '')
          }
        >
          {items.map((image, index) => (
            <MessageImage key={image.key} image={image} onOpen={() => setPreview(index)} />
          ))}
        </div>
      )}
      <MessageFiles files={files} />
      {preview !== null && <ImagePreviewDialog images={items} index={preview} onClose={() => setPreview(null)} />}
    </>
  );
}

export function ComposerAttachments({ attachments = [], onRemove, disabled = false }) {
  const [preview, setPreview] = useState(null);
  const entries = attachments.map((file, index) => ({
    key: file.id ?? file.name + ':' + index,
    name: file.name,
    src: file.bytes ? attachmentDataUrl(file) : null,
    file,
  }));
  const images = entries.filter((entry) => entry.src);
  const files = entries.filter((entry) => !entry.src);
  if (!attachments.length) return null;
  return (
    <div className="attachment-stack">
      {images.length > 0 && (
        <div className="attachment-media-row">
          {images.map((entry, index) => (
            <div className="attachment-tile" key={entry.key}>
              <button
                type="button"
                className="attachment-tile-button"
                aria-label={'Preview ' + entry.name}
                title={entry.name}
                onClick={() => setPreview(index)}
              >
                <img src={entry.src} alt={entry.name} />
              </button>
              <button
                type="button"
                className="attachment-tile-remove"
                aria-label={'Remove ' + entry.name}
                title={'Remove ' + entry.name}
                disabled={disabled}
                onClick={() => onRemove?.(entry.file)}
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
      {files.length > 0 && (
        <div className="attachment-list">
          {files.map((entry) => (
            <span className="attachment" key={entry.key}>
              <FileText size={14} />
              <span title={entry.name}>{entry.name}</span>
              <IconButton label={'Remove ' + entry.name} disabled={disabled} onClick={() => onRemove?.(entry.file)}>
                <X size={13} />
              </IconButton>
            </span>
          ))}
        </div>
      )}
      {preview !== null && <ImagePreviewDialog images={images} index={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}
