import { Marked } from 'marked';

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/;

export function localMarkdownImagePath(src) {
  if (typeof src !== 'string') return null;
  let value = src.trim();
  if (!value) return null;
  if (value.startsWith('<') && value.endsWith('>')) value = value.slice(1, -1).trim();
  if (!value || value.startsWith('#')) return null;
  if (value.startsWith('//')) return null;
  if (SCHEME.test(value) && !WINDOWS_DRIVE_PATH.test(value)) return null;
  value = value.split(/[?#]/, 1)[0] ?? '';
  if (!value) return null;
  try {
    value = decodeURIComponent(value);
  } catch {
    /* Keep a literal percent sign when the path is not valid URI encoding. */
  }
  return value || null;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function prepareMarkdown(text, { htmlVisuals = false } = {}) {
  const images = [];
  const mermaids = [];
  const visuals = [];
  const parser = new Marked({ gfm: true });
  parser.use({
    renderer: {
      code({ text: source, lang, raw }) {
        if (htmlVisuals && lang?.trim() === 'html-render' && source.trim() && source.length <= 256 * 1024) {
          const opener = raw.match(/^ {0,3}(`{3,}|~{3,})html-render[^\S\n]*\n/)?.[1];
          if (opener && new RegExp('\\n {0,3}' + opener[0] + '{' + opener.length + ',}[ \t]*$').test(raw.trimEnd())) {
            visuals.push(source);
            return '';
          }
        }
        if (typeof lang !== 'string' || lang.trim().toLowerCase() !== 'mermaid') return false;
        const index = mermaids.length;
        mermaids.push({ index, source });
        return `<div class="mermaid-block" data-mermaid="${index}"><pre><code>${escapeHtml(source)}</code></pre></div>`;
      },
      image({ href, text: alt }) {
        const path = localMarkdownImagePath(href);
        if (!path) return false;
        const index = images.length;
        const altText = typeof alt === 'string' ? alt : '';
        images.push({ index, path, alt: altText });
        return `<img data-local-image="${index}" alt="${escapeHtml(altText)}">`;
      },
    },
  });
  const html = parser.parse(String(text ?? ''));
  return { html: typeof html === 'string' ? html : '', images, mermaids, visuals };
}
