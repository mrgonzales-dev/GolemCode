import DOMPurify from 'dompurify';
import { prepareMarkdown } from './markdownImages.js';

const ALLOWED_TAGS = [
  'div',
  'p',
  'br',
  'em',
  'strong',
  'del',
  'code',
  'pre',
  'blockquote',
  'ul',
  'ol',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'a',
  'img',
];

const ALLOWED_ATTR = ['href', 'src', 'alt', 'class', 'data-local-image', 'data-mermaid'];
export const ALLOWED_URI_REGEXP = /^(?:(?:https?|mailto):|data:image\/(?:png|jpe?g|gif|webp);base64,)/i;

export function markdownHtml(text, options) {
  const { html, images, mermaids, visuals } = prepareMarkdown(text, options);
  return {
    html: DOMPurify.sanitize(html, {
      ALLOWED_TAGS,
      ALLOWED_ATTR,
      ALLOWED_URI_REGEXP,
    }),
    images,
    mermaids,
    visuals,
  };
}
