import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BROWSER_DEFAULT_WIDTH,
  BROWSER_MAX_TABS,
  BROWSER_MAX_WIDTH,
  BROWSER_MIN_WIDTH,
  BROWSER_PARTITION_PREFIX,
  BROWSER_STATE_VERSION,
  BROWSER_TAB_TITLE_MAX_LENGTH,
  BROWSER_URL_MAX_LENGTH,
  allowedGuestUrl,
  browserPartition,
  browserUserAgent,
  clampBrowserWidth,
  createBrowserTab,
  defaultBrowserState,
  isBrowserPartition,
  normalizeBrowserState,
  normalizeBrowserTabTitle,
  normalizeBrowserUrl,
} from '../src/shared/browser.js';

const ids = () => {
  let n = 0;
  return () => `gen-${++n}`;
};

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

test('defaultBrowserState is version 2 with one blank tab', () => {
  assert.equal(BROWSER_STATE_VERSION, 2);
  assert.equal(BROWSER_MAX_TABS, 20);
  assert.deepEqual(defaultBrowserState(), {
    version: 2,
    open: false,
    width: 420,
    activeTabId: 'tab-1',
    tabs: [{ id: 'tab-1', url: '', title: '' }],
  });
  assert.deepEqual(defaultBrowserState().tabs, [createBrowserTab('tab-1')]);
});

test('normalizeBrowserState migrates v1 state into one normalized tab', () => {
  assert.deepEqual(
    normalizeBrowserState({ version: 1, open: true, url: 'localhost:3000', width: 900 }, { createId: ids() }),
    {
      version: 2,
      open: true,
      width: 640,
      activeTabId: 'gen-1',
      tabs: [{ id: 'gen-1', url: 'http://localhost:3000/', title: '' }],
    },
  );
  assert.deepEqual(
    normalizeBrowserState({ version: 1, open: 'true', url: 'javascript:alert(1)', width: 'wide' }, { createId: ids() }),
    {
      version: 2,
      open: false,
      width: 420,
      activeTabId: 'gen-1',
      tabs: [{ id: 'gen-1', url: '', title: '' }],
    },
  );
});

test('normalizeBrowserState repairs duplicate/invalid ids, titles, active tab, and cap', () => {
  const raw = {
    version: 2,
    open: true,
    width: 500,
    activeTabId: 'missing',
    tabs: [
      { id: 'a', url: 'example.com', title: '  Hello   world  ' },
      { id: 'a', url: 'bad-scheme:foo', title: 42 },
      { id: '', url: 'https://two.test/', title: 'Two' },
      'nope',
      { id: 'c', url: 'http://localhost:5173', title: 'x'.repeat(500) },
    ],
  };
  const next = normalizeBrowserState(raw, { createId: ids() });
  assert.equal(next.version, 2);
  assert.equal(next.open, true);
  assert.equal(next.width, 500);
  assert.equal(next.activeTabId, 'a');
  assert.deepEqual(
    next.tabs.map((tab) => tab.id),
    ['a', 'gen-1', 'gen-2', 'c'],
  );
  assert.equal(next.tabs[0].url, 'https://example.com/');
  assert.equal(next.tabs[0].title, 'Hello world');
  assert.equal(next.tabs[1].url, '');
  assert.equal(next.tabs[1].title, '');
  assert.equal(next.tabs[2].url, 'https://two.test/');
  assert.equal(next.tabs[3].url, 'http://localhost:5173/');
  assert.equal(next.tabs[3].title.length, BROWSER_TAB_TITLE_MAX_LENGTH);
  assert.equal(normalizeBrowserState({ version: 2, tabs: [] }, { createId: ids() }).activeTabId, 'gen-1');
  const many = normalizeBrowserState(
    { version: 2, tabs: Array.from({ length: 25 }, (_, i) => ({ id: `t${i}`, url: '', title: '' })) },
    { createId: ids() },
  );
  assert.equal(many.tabs.length, BROWSER_MAX_TABS);
  assert.equal(many.activeTabId, 't0');
  assert.equal(normalizeBrowserState({ version: 2, tabs: [{ id: 'a' }], activeTabId: 'a' }).activeTabId, 'a');
});

test('normalizeBrowserState defaults for non-object input', () => {
  assert.deepEqual(normalizeBrowserState(null), defaultBrowserState());
  assert.deepEqual(normalizeBrowserState([]), defaultBrowserState());
});

test('normalizeBrowserTabTitle trims, collapses whitespace, and caps length', () => {
  assert.equal(normalizeBrowserTabTitle('  a\n\t b  '), 'a b');
  assert.equal(normalizeBrowserTabTitle(42), '');
  assert.equal(normalizeBrowserTabTitle('x'.repeat(300)).length, BROWSER_TAB_TITLE_MAX_LENGTH);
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
