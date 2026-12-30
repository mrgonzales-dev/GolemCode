import DOMPurify from 'dompurify';

let mermaidPromise = null;
let renderCounter = 0;
let styleCounter = 0;

function loadMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid').then((module) => {
      const api = module.default;
      api.initialize({
        startOnLoad: false,
        theme: 'dark',
        securityLevel: 'strict',
        suppressErrorRendering: true,
        flowchart: { htmlLabels: false },
      });
      return api;
    });
  }
  return mermaidPromise;
}

export async function renderMermaidDiagram(source) {
  const api = await loadMermaid();
  renderCounter += 1;
  const result = await api.render(`golem-mermaid-${renderCounter}`, source);
  return result.svg;
}

function sanitizeMermaidSvg(svg) {
  return DOMPurify.sanitize(String(svg), {
    USE_PROFILES: { svg: true, svgFilters: true, html: true },
  });
}

// The app CSP blocks inline style attributes, which Mermaid relies on for its
// theme variables. Move every style attribute (and any embedded <style>) into
// generated rules in a single nonce-backed stylesheet instead.
export function mermaidElement(svg) {
  const parsed = document.createElement('div');
  parsed.innerHTML = sanitizeMermaidSvg(svg);
  const rules = [];
  for (const style of parsed.querySelectorAll('style')) {
    if (style.textContent.trim()) rules.push(style.textContent);
    style.remove();
  }
  for (const el of parsed.querySelectorAll('[style]')) {
    const declarations = el.getAttribute('style');
    el.removeAttribute('style');
    if (!declarations?.trim()) continue;
    styleCounter += 1;
    const className = `golem-mermaid-style-${styleCounter}`;
    el.classList.add(className);
    rules.push(`.${className}{${declarations}}`);
  }
  const holder = document.createElement('div');
  holder.className = 'mermaid-diagram';
  if (rules.length) {
    const style = document.createElement('style');
    style.setAttribute('nonce', 'golemcode-editor');
    style.textContent = rules.join('\n');
    holder.appendChild(style);
  }
  holder.append(...parsed.childNodes);
  return holder;
}
