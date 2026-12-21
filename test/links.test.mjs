import assert from 'node:assert/strict';
import { test } from 'node:test';
import { externalUrl } from '../src/main/links.mjs';
import { ALLOWED_URI_REGEXP } from '../src/renderer/lib/markdown.js';

test('externalUrl allows http, https, and mailto links', () => {
  assert.equal(externalUrl('https://example.com/a b'), 'https://example.com/a%20b');
  assert.equal(externalUrl('http://example.com/'), 'http://example.com/');
  assert.equal(externalUrl('mailto:hi@example.com'), 'mailto:hi@example.com');
});

test('externalUrl rejects unsupported and relative links', () => {
  for (const value of [
    'javascript:alert(1)',
    'file:///etc/passwd',
    'data:text/html,x',
    '#frag',
    '/relative',
    'not a url',
  ]) {
    assert.throws(() => externalUrl(value), /Unsupported link\./);
  }
});

test('markdown URI allowlist only allows external links and data images', () => {
  assert.equal(ALLOWED_URI_REGEXP.test('https://example.com'), true);
  assert.equal(ALLOWED_URI_REGEXP.test('mailto:hi@example.com'), true);
  assert.equal(ALLOWED_URI_REGEXP.test('data:image/png;base64,AAAA'), true);
  assert.equal(ALLOWED_URI_REGEXP.test('/relative'), false);
  assert.equal(ALLOWED_URI_REGEXP.test('#anchor'), false);
  assert.equal(ALLOWED_URI_REGEXP.test('javascript:alert(1)'), false);
});
