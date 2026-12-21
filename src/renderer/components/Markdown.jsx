import { useEffect, useMemo, useRef } from 'react';
import { markdownHtml } from '../lib/markdown.js';

const api = window.golem;

export function Markdown({ text, onError }) {
  const container = useRef(null);
  const html = useMemo(() => markdownHtml(text), [text]);
  useEffect(() => {
    const root = container.current;
    if (!root) return;
    const buttons = [...root.querySelectorAll('pre')].map((pre) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'copy-code';
      button.textContent = 'Copy';
      button.addEventListener('click', () => {
        const clone = pre.cloneNode(true);
        clone.querySelector('.copy-code')?.remove();
        void navigator.clipboard.writeText(clone.textContent).then(() => {
          button.textContent = 'Copied';
          setTimeout(() => {
            button.textContent = 'Copy';
          }, 1500);
        });
      });
      pre.appendChild(button);
      return button;
    });
    return () => buttons.forEach((button) => button.remove());
  }, [html]);
  return (
    <div
      ref={container}
      className="markdown"
      onClick={(event) => {
        const link = event.target.closest('a[href]');
        if (!link) return;
        event.preventDefault();
        void api.openExternal(link.getAttribute('href')).catch((error) => onError?.(error.message));
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
