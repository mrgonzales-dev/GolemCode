import DOMPurify from 'dompurify';
import { marked } from 'marked';

const ALLOWED_TAGS = [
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

const ALLOWED_ATTR = ['href', 'src', 'alt'];
export const ALLOWED_URI_REGEXP = /^(?:(?:https?|mailto):|data:image\/(?:png|jpe?g|gif|webp);base64,)/i;

export function markdownHtml(text) {
  return DOMPurify.sanitize(marked.parse(text, { gfm: true }), {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOWED_URI_REGEXP,
  });
}
