import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyToClipboard } from '../src/renderer/lib/clipboard.js';

const globalNames = ['navigator', 'window', 'document'];
const descriptors = Object.fromEntries(
  globalNames.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]),
);

function setGlobal(name, value) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

function restoreGlobals() {
  for (const name of globalNames) {
    const descriptor = descriptors[name];
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  }
}

// Installs controllable clipboard backends. Options:
//   web: 'throw' | 'missing' | undefined(resolve)
//   ipc: 'throw' | 'missing' | undefined(resolve)
//   exec: false makes execCommand report failure; anything else reports success.
function installBackends({ web, ipc, exec = true } = {}) {
  const calls = { web: [], ipc: [], exec: [] };

  setGlobal('navigator', {
    clipboard:
      web === 'missing'
        ? undefined
        : {
            writeText: async (text) => {
              calls.web.push(text);
              if (web === 'throw') throw new Error('Write permission denied.');
            },
          },
  });

  setGlobal('window', {
    golem:
      ipc === 'missing'
        ? undefined
        : {
            copyText: async (text) => {
              calls.ipc.push(text);
              if (ipc === 'throw') throw new Error('IPC clipboard failed.');
            },
          },
  });

  setGlobal('document', {
    body: { appendChild() {} },
    createElement: () => ({
      value: '',
      style: {},
      setAttribute() {},
      focus() {},
      select() {},
      remove() {},
    }),
    execCommand: (command) => {
      calls.exec.push(command);
      return exec !== false;
    },
  });

  return calls;
}

test.afterEach(() => restoreGlobals());

test('copyToClipboard uses the async Clipboard API and skips fallbacks on success', async () => {
  const calls = installBackends();
  const result = await copyToClipboard('tool output');
  assert.equal(result, true);
  assert.deepEqual(calls.web, ['tool output']);
  assert.deepEqual(calls.ipc, []);
  assert.deepEqual(calls.exec, []);
});

test('copyToClipboard falls back to the Electron IPC bridge when the web API is denied', async () => {
  const calls = installBackends({ web: 'throw' });
  const result = await copyToClipboard('shell output');
  assert.equal(result, true);
  assert.deepEqual(calls.web, ['shell output']);
  assert.deepEqual(calls.ipc, ['shell output']);
  assert.deepEqual(calls.exec, []);
});

test('copyToClipboard falls back to execCommand when web and IPC are unavailable', async () => {
  const calls = installBackends({ web: 'missing', ipc: 'missing' });
  const result = await copyToClipboard('legacy copy');
  assert.equal(result, true);
  assert.deepEqual(calls.exec, ['copy']);
});

test('copyToClipboard returns false when every backend fails', async () => {
  const calls = installBackends({ web: 'throw', ipc: 'throw', exec: false });
  const result = await copyToClipboard('doomed');
  assert.equal(result, false);
  assert.deepEqual(calls.web, ['doomed']);
  assert.deepEqual(calls.ipc, ['doomed']);
  assert.deepEqual(calls.exec, ['copy']);
});

test('copyToClipboard coerces nullish and non-string values to text', async () => {
  const calls = installBackends();
  assert.equal(await copyToClipboard(undefined), true);
  assert.equal(await copyToClipboard(null), true);
  assert.equal(await copyToClipboard(42), true);
  assert.deepEqual(calls.web, ['', '', '42']);
});
