import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BROWSER_DEFAULT_WIDTH,
  BROWSER_MAX_WIDTH,
  BROWSER_MIN_WIDTH,
  BROWSER_PARTITION_PREFIX,
  BROWSER_URL_MAX_LENGTH,
  allowedGuestUrl,
  browserPartition,
  browserUserAgent,
  clampBrowserWidth,
  defaultBrowserState,
  isBrowserPartition,
  normalizeBrowserState,
  normalizeBrowserUrl,
} from '../src/shared/browser.js';

test('normalizeBrowserUrl accepts http/https and local addresses', () => {
  assert.equal(normalizeBrowserUrl('  example.com  '), 'https://example.com/');
  assert.equal(normalizeBrowserUrl('http://localhost:3000/a?b=1'), 'http://localhost:3000/a?b=1');
  assert.equal(normalizeBrowserUrl('localhost:5173'), 'http://localhost:5173/');
  assert.equal(normalizeBrowserUrl('127.0.0.1:8080/x'), 'http://127.0.0.1:8080/x');
  assert.equal(normalizeBrowserUrl('[::1]:3000'), 'http://[::1]:3000/');
  assert.equal(normalizeBrowserUrl('//example.com/p'), 'https://example.com/p');
});

test('normalizeBrowserUrl rejects unsupported schemes, credentials, empty, and long values', () => {
  for (const bad of [
    '',
    '   ',
    null,
    undefined,
    42,
    'javascript:alert(1)',
    'file:///etc/passwd',
    'data:text/html,x',
    'ftp://example.com',
    'chrome://settings',
    'mailto:a@b.c',
    'https://user:pass@example.com',
    'https://' + 'a'.repeat(BROWSER_URL_MAX_LENGTH) + '.com',
  ]) {
    assert.equal(normalizeBrowserUrl(bad), null, String(bad).slice(0, 40));
  }
});

test('allowedGuestUrl allows http/https and about:blank only', () => {
  assert.equal(allowedGuestUrl('https://example.com'), 'https://example.com/');
  assert.equal(allowedGuestUrl('http://localhost:3000'), 'http://localhost:3000/');
  assert.equal(allowedGuestUrl(' about:blank '), 'about:blank');
  assert.equal(allowedGuestUrl('file:///etc/passwd'), null);
  assert.equal(allowedGuestUrl('javascript:alert(1)'), null);
  assert.equal(allowedGuestUrl('data:text/html,x'), null);
  assert.equal(allowedGuestUrl(''), null);
});

test('browserPartition and isBrowserPartition allow only safe project ids', () => {
  assert.equal(BROWSER_PARTITION_PREFIX, 'persist:golemcode-browser-');
  assert.equal(browserPartition('project-a'), 'persist:golemcode-browser-project-a');
  assert.equal(browserPartition('bad/id'), null);
  assert.equal(browserPartition(''), null);
  assert.equal(browserPartition('a:b'), null);
  assert.equal(isBrowserPartition('persist:golemcode-browser-project-a'), true);
  assert.equal(isBrowserPartition('persist:golemcode-browser-'), false);
  assert.equal(isBrowserPartition('persist:other-project'), false);
  assert.equal(isBrowserPartition('t3code-preview-x'), false);
});

test('clampBrowserWidth rounds and clamps, defaulting invalid values', () => {
  assert.equal(clampBrowserWidth(500.4), 500);
  assert.equal(clampBrowserWidth(100), BROWSER_MIN_WIDTH);
  assert.equal(clampBrowserWidth(999), BROWSER_MAX_WIDTH);
  assert.equal(clampBrowserWidth('x'), BROWSER_DEFAULT_WIDTH);
  assert.equal(clampBrowserWidth(Number.NaN), BROWSER_DEFAULT_WIDTH);
});

test('normalizeBrowserState defaults and sanitizes stored state', () => {
  assert.deepEqual(normalizeBrowserState(null), defaultBrowserState());
  assert.deepEqual(normalizeBrowserState([]), defaultBrowserState());
  assert.deepEqual(normalizeBrowserState({ open: true, url: 'localhost:3000', width: 900 }), {
    version: 1,
    open: true,
    url: 'http://localhost:3000/',
    width: BROWSER_MAX_WIDTH,
  });
  assert.deepEqual(normalizeBrowserState({ open: 'true', url: 'javascript:alert(1)', width: 'wide' }), {
    version: 1,
    open: false,
    url: '',
    width: BROWSER_DEFAULT_WIDTH,
  });
});

test('browserUserAgent strips Electron and GolemCode tokens', () => {
  const raw =
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) GolemCode/0.1.0 Chrome/142.0.0.0 Electron/45.8.2 Safari/537.36';
  assert.equal(
    browserUserAgent(raw),
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
  );
  assert.equal(browserUserAgent('Mozilla/5.0 Chrome/1.0'), 'Mozilla/5.0 Chrome/1.0');
});
