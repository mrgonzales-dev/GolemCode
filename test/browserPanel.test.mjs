import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  browserPanelVisible,
  browserTabTitle,
  browserToggleState,
  pickBrowserFavicon,
  resizeBrowserWidth,
  tabStatusDefaults,
} from '../src/renderer/lib/browserPanel.js';

test('browserToggleState reflects open state and disables with editor', () => {
  assert.deepEqual(browserToggleState(), { pressed: false, disabled: false });
  assert.deepEqual(browserToggleState({ browserOpen: true }), { pressed: true, disabled: false });
  assert.deepEqual(browserToggleState({ browserOpen: true, editorOpen: true }), {
    pressed: false,
    disabled: true,
  });
  assert.deepEqual(browserToggleState({ browserOpen: false, editorOpen: true }), {
    pressed: false,
    disabled: true,
  });
});

test('browserPanelVisible requires open and no editor', () => {
  assert.equal(browserPanelVisible({}), false);
  assert.equal(browserPanelVisible({ browserOpen: true }), true);
  assert.equal(browserPanelVisible({ browserOpen: true, editorOpen: true }), false);
  assert.equal(browserPanelVisible({ browserOpen: false, editorOpen: false }), false);
});

test('browserTabTitle prefers title, then hostname, then New tab', () => {
  assert.equal(browserTabTitle({ title: ' Docs ', url: 'https://example.com/x' }), 'Docs');
  assert.equal(browserTabTitle({ title: '', url: 'https://www.example.com/x' }), 'www.example.com');
  assert.equal(browserTabTitle({ title: '   ', url: 'http://localhost:3000/' }), 'localhost');
  assert.equal(browserTabTitle({ title: '', url: '' }), 'New tab');
  assert.equal(browserTabTitle({ title: '', url: 'not a url' }), 'New tab');
});

test('pickBrowserFavicon only accepts https/data image urls', () => {
  assert.equal(pickBrowserFavicon(['http://x/f.ico', 'https://x/f.ico']), 'https://x/f.ico');
  assert.equal(pickBrowserFavicon(['data:image/png;base64,AAA']), 'data:image/png;base64,AAA');
  assert.equal(pickBrowserFavicon(['javascript:alert(1)', 'http://x']), null);
  assert.equal(pickBrowserFavicon('https://x'), null);
  assert.equal(pickBrowserFavicon(['https://x/' + 'a'.repeat(4100)]), null);
});

test('tabStatusDefaults returns idle status', () => {
  assert.deepEqual(tabStatusDefaults(), { loading: false, canBack: false, canForward: false, error: false });
});

test('resizeBrowserWidth widens when dragging left edge left and clamps', () => {
  assert.equal(resizeBrowserWidth({ startWidth: 420, startX: 500, currentX: 450 }), 470);
  assert.equal(resizeBrowserWidth({ startWidth: 420, startX: 500, currentX: 300 }), 620);
  assert.equal(resizeBrowserWidth({ startWidth: 420, startX: 500, currentX: 900 }), 300);
  assert.equal(resizeBrowserWidth({ startWidth: 620, startX: 500, currentX: 0 }), 640);
  assert.equal(resizeBrowserWidth({ startWidth: 420, startX: 500, currentX: 'x' }), 420);
});
