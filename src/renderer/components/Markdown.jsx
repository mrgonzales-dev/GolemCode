import { useEffect, useMemo, useRef, useState } from 'react';
import { bytesDataUrl } from '../lib/attachments.js';
import { copyToClipboard } from '../lib/clipboard.js';
import { bindLocalImageLoad } from '../lib/localImageLoad.js';
import { markdownHtml } from '../lib/markdown.js';
import { mermaidElement, renderMermaidDiagram } from '../lib/mermaidDiagram.js';
import { HtmlVisual } from './HtmlVisual.jsx';
import { ImagePreviewDialog } from './Attachments.jsx';

const api = window.golem;

function basenameOf(path) {
  const parts = String(path ?? '').split(/[\\/]/);
  return parts.at(-1) || 'image';
}

function replaceUnavailable(img, alt) {
  if (!img?.isConnected) return;
  const fallback = document.createElement('span');
  fallback.className = 'markdown-image-unavailable';
  fallback.textContent = alt ? 'Image unavailable · ' + alt : 'Image unavailable';
  img.replaceWith(fallback);
}

// Wires an imperatively-created code/diagram Copy button. The text is read
// lazily so callers can clone the source node at click time.
function bindCopyButton(button, readText) {
  let timer;
  button.addEventListener('click', () => {
    void copyToClipboard(readText()).then((ok) => {
      if (!button.isConnected) return;
      button.textContent = ok ? 'Copied' : 'Copy failed';
      button.classList.toggle('copy-failed', !ok);
      clearTimeout(timer);
      timer = setTimeout(
        () => {
          if (!button.isConnected) return;
          button.textContent = 'Copy';
          button.classList.remove('copy-failed');
        },
        ok ? 1500 : 2200,
      );
    });
  });
}

export function Markdown({ text, onError, htmlVisuals = false }) {
  const container = useRef(null);
  const loadedRef = useRef(new Map());
  const pendingRef = useRef(new Map());
  const [preview, setPreview] = useState(null);
  const { html, images, mermaids, visuals } = useMemo(() => markdownHtml(text, { htmlVisuals }), [text, htmlVisuals]);

  useEffect(() => {
    const root = container.current;
    if (!root) return undefined;
    const buttons = [...root.querySelectorAll('pre')].map((pre) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'copy-code';
      button.textContent = 'Copy';
      bindCopyButton(button, () => {
        const clone = pre.cloneNode(true);
        clone.querySelector('.copy-code')?.remove();
        return clone.textContent;
      });
      pre.appendChild(button);
      return button;
    });

    let active = true;
    const resolveLocalImage = (path) => {
      if (loadedRef.current.has(path)) return Promise.resolve(loadedRef.current.get(path));
      if (pendingRef.current.has(path)) return pendingRef.current.get(path);
      const pending = Promise.resolve()
        .then(() => api.workspaceImage(path))
        .then((media) => {
          const src = media && media.mime && media.bytes ? bytesDataUrl(media.bytes, media.mime) : null;
          const value = src
            ? { src, name: typeof media.name === 'string' && media.name ? media.name : basenameOf(path) }
            : null;
          loadedRef.current.set(path, value);
          pendingRef.current.delete(path);
          return value;
        })
        .catch(() => {
          loadedRef.current.set(path, null);
          pendingRef.current.delete(path);
          return null;
        });
      pendingRef.current.set(path, pending);
      return pending;
    };

    const applyLoaded = (img, image, loaded) => {
      if (!active || !img.isConnected) return;
      if (!loaded?.src) {
        replaceUnavailable(img, image.alt);
        return;
      }
      const label = image.alt || loaded.name;
      bindLocalImageLoad(img, loaded.src, {
        isActive: () => active,
        onLoad: () => {
          if (!img.isConnected) return;
          img.alt = label;
          img.setAttribute('aria-label', 'Preview ' + label);
        },
        onError: () => {
          loadedRef.current.set(image.path, null);
          replaceUnavailable(img, image.alt);
        },
      });
    };

    for (const img of root.querySelectorAll('img[data-local-image]')) {
      const image = images[Number(img.getAttribute('data-local-image'))];
      if (!image) {
        replaceUnavailable(img, '');
        continue;
      }
      const label = image.alt || basenameOf(image.path);
      img.setAttribute('role', 'button');
      img.setAttribute('tabindex', '0');
      img.draggable = true;
      img.alt = label;
      img.setAttribute('aria-label', 'Preview ' + label);
      if (loadedRef.current.has(image.path)) {
        applyLoaded(img, image, loadedRef.current.get(image.path));
      } else {
        void resolveLocalImage(image.path).then((loaded) => applyLoaded(img, image, loaded));
      }
    }

    for (const block of root.querySelectorAll('[data-mermaid]')) {
      const diagram = mermaids[Number(block.getAttribute('data-mermaid'))];
      if (!diagram) continue;
      void renderMermaidDiagram(diagram.source)
        .then((svg) => {
          if (!active || !block.isConnected) return;
          block.classList.add('mermaid-rendered');
          block.replaceChildren();
          block.appendChild(mermaidElement(svg));
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'copy-code';
          button.textContent = 'Copy';
          bindCopyButton(button, () => diagram.source);
          block.appendChild(button);
        })
        .catch(() => {
          if (active && block.isConnected) block.classList.add('mermaid-failed');
        });
    }

    return () => {
      active = false;
      buttons.forEach((button) => button.remove());
    };
  }, [html, images, mermaids]);

  function openPreview(img) {
    if (img.dataset.loaded !== 'true') return false;
    const image = images[Number(img.getAttribute('data-local-image'))];
    if (!image) return false;
    const loaded = loadedRef.current.get(image.path);
    if (!loaded?.src) return false;
    const entries = [];
    let selected = -1;
    for (const entry of images) {
      const cached = loadedRef.current.get(entry.path);
      if (!cached?.src) continue;
      if (entry === image) selected = entries.length;
      entries.push({ key: entry.index, name: entry.alt || cached.name, src: cached.src });
    }
    if (selected < 0) return false;
    setPreview({ images: entries, index: selected });
    return true;
  }

  return (
    <>
      {visuals.map((source, index) => (
        <HtmlVisual key={index} source={source} />
      ))}
      <div
        ref={container}
        className="markdown"
        onClick={(event) => {
          const image = event.target.closest?.('img[data-local-image]');
          if (image && !image.closest('a[href]')) {
            if (openPreview(image)) {
              event.preventDefault();
              return;
            }
          }
          const link = event.target.closest?.('a[href]');
          if (!link) return;
          event.preventDefault();
          void api.openExternal(link.getAttribute('href')).catch((error) => onError?.(error.message));
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          const image = event.target.closest?.('img[data-local-image]');
          if (!image || image.closest('a[href]')) return;
          if (openPreview(image)) event.preventDefault();
        }}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {preview && <ImagePreviewDialog images={preview.images} index={preview.index} onClose={() => setPreview(null)} />}
    </>
  );
}
