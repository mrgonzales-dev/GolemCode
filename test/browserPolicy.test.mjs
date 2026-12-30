import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BROWSER_ALLOWED_PERMISSIONS,
  browserGuestAllowed,
  browserPermissionAllowed,
  hardenGuestPreferences,
} from '../src/main/browserPolicy.mjs';

test('hardenGuestPreferences removes preload and forces safe guest flags', () => {
  const prefs = {
    preload: '/tmp/evil.js',
    nodeIntegration: true,
    contextIsolation: false,
    sandbox: false,
    webviewTag: true,
    webSecurity: false,
    allowRunningInsecureContent: true,
    experimentalFeatures: true,
    plugins: true,
    nodeIntegrationInSubFrames: true,
  };
  hardenGuestPreferences(prefs);
  assert.equal('preload' in prefs, false);
  assert.deepEqual(prefs, {
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    contextIsolation: true,
    webviewTag: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    plugins: false,
  });
});

test('browserGuestAllowed requires own project partition and safe src', () => {
  const projectIds = ['project-a'];
  assert.equal(
    browserGuestAllowed({
      partition: 'persist:golemcode-browser-project-a',
      src: 'https://example.com',
      projectIds,
    }),
    true,
  );
  assert.equal(
    browserGuestAllowed({ partition: 'persist:golemcode-browser-project-a', src: '', projectIds }),
    true,
  );
  assert.equal(
    browserGuestAllowed({ partition: 'persist:golemcode-browser-project-a', src: undefined, projectIds }),
    true,
  );
  assert.equal(
    browserGuestAllowed({
      partition: 'persist:golemcode-browser-project-a',
      src: 'about:blank',
      projectIds,
    }),
    true,
  );
  assert.equal(
    browserGuestAllowed({
      partition: 'persist:golemcode-browser-project-b',
      src: 'https://example.com',
      projectIds,
    }),
    false,
  );
  assert.equal(
    browserGuestAllowed({
      partition: 'persist:other-project-a',
      src: 'https://example.com',
      projectIds,
    }),
    false,
  );
  assert.equal(
    browserGuestAllowed({
      partition: 'persist:golemcode-browser-project-a',
      src: 'file:///etc/passwd',
      projectIds,
    }),
    false,
  );
  assert.equal(
    browserGuestAllowed({
      partition: 'persist:golemcode-browser-project-a',
      src: 'javascript:alert(1)',
      projectIds,
    }),
    false,
  );
});

test('browserPermissionAllowed allows only clipboard-sanitized-write', () => {
  assert.deepEqual([...BROWSER_ALLOWED_PERMISSIONS], ['clipboard-sanitized-write']);
  assert.equal(browserPermissionAllowed('clipboard-sanitized-write'), true);
  for (const denied of ['media', 'geolocation', 'notifications', 'fullscreen', 'pointerLock', 'openExternal']) {
    assert.equal(browserPermissionAllowed(denied), false);
  }
});
