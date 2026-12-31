import DOMPurify from 'dompurify';
import { useMemo } from 'react';

const STYLE_NONCE = 'golemcode-editor';
const TAGS = (
  'html head body style main section article aside header footer nav div span p br hr ' +
  'h1 h2 h3 h4 h5 h6 strong em b i small sub sup mark pre code blockquote ' +
  'ul ol li dl dt dd table caption colgroup col thead tbody tfoot tr td th ' +
  'figure figcaption img details summary meter progress'
).split(' ');
const ATTRIBUTES =
  'id class style title lang dir role alt src width height colspan rowspan scope open value min max'.split(' ');

function visualDocument(source) {
  const html = DOMPurify.sanitize(source, {
    WHOLE_DOCUMENT: true,
    RETURN_DOM: true,
    ALLOWED_TAGS: TAGS,
    ALLOWED_ATTR: ATTRIBUTES,
  });
  const head = html.querySelector('head');
  const policy = html.ownerDocument.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content =
    "default-src 'none'; style-src 'nonce-" + STYLE_NONCE + "'; img-src data:; base-uri 'none'; form-action 'none'";
  head.prepend(policy);

  for (const img of html.querySelectorAll('img[src]')) {
    if (!/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(img.getAttribute('src'))) {
      img.removeAttribute('src');
    }
  }

  // The frame inherits the app's nonce-based style policy. Preserve inline
  // declarations as rules in a trusted style block inside the isolated frame.
  const inlineStyles = [];
  const declarations = document.createElement('div').style;
  for (const [index, element] of [...html.querySelectorAll('[style]')].entries()) {
    declarations.cssText = element.getAttribute('style');
    const css = declarations.cssText.replaceAll('<', '\\3c ');
    element.removeAttribute('style');
    element.setAttribute('data-golem-visual-style', String(index));
    inlineStyles.push(`[data-golem-visual-style="${index}"]:not(#golem-visual-inline) { ${css} }`);
  }

  const defaults = html.ownerDocument.createElement('style');
  defaults.textContent = ':root { color-scheme: light dark; font: 16px system-ui; } body { margin: 16px; }';
  policy.after(defaults);
  const inline = html.ownerDocument.createElement('style');
  inline.textContent = inlineStyles.join('\n');
  html.querySelector('body').append(inline);
  for (const style of html.querySelectorAll('style')) style.setAttribute('nonce', STYLE_NONCE);
  return '<!doctype html>' + html.outerHTML;
}

export function HtmlVisual({ source }) {
  const srcDoc = useMemo(() => visualDocument(source), [source]);
  return (
    <iframe
      className="thread-html-visual"
      title="HTML visual"
      sandbox=""
      referrerPolicy="no-referrer"
      srcDoc={srcDoc}
    />
  );
}
