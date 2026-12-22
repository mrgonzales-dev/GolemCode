import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  activateProviderThread,
  activeProviderThread,
  createProviderThreadRecord,
  hydrateProviderThreads,
  legacyProviderThreadId,
  setProviderThreadNative,
} from '../src/engine/chat/providerThreads.mjs';

test('legacy session hydrates one OpenCode provider thread and syncs active session alias', () => {
  const record = {
    id: 'c1',
    session: 'ses_legacy',
    selection: { providerID: 'openai', id: 'm' },
    permission: 'ask',
    created: 5,
    updated: 9,
  };
  const threads = hydrateProviderThreads(record);
  assert.equal(threads.length, 1);
  assert.deepEqual(threads[0], {
    id: 'legacy:c1',
    chatId: 'c1',
    instanceId: 'opencode',
    driver: 'opencode',
    nativeThreadId: 'ses_legacy',
    selection: { providerID: 'openai', id: 'm' },
    permission: 'supervised',
    status: 'idle',
    created: 5,
    updated: 9,
  });
  const defaulted = hydrateProviderThreads({ id: 'c-default', session: 'ses_default', created: 1, updated: 2 });
  assert.equal(defaulted[0].permission, 'full-access');
  assert.equal(record.activeProviderThreadId, 'legacy:c1');
  assert.equal(activeProviderThread(record), threads[0]);
  assert.equal(legacyProviderThreadId('c1'), 'legacy:c1');
});

test('createProviderThreadRecord uses selection instance/driver and activate updates legacy session', () => {
  const record = { id: 'c2', providerThreads: [], activeProviderThreadId: null };
  const thread = createProviderThreadRecord(
    'c2',
    { instanceId: 'codex', driver: 'codex', providerID: 'codex', id: 'gpt-6' },
    { permission: 'supervised', directory: '/w' },
  );
  record.providerThreads.push(thread);
  activateProviderThread(record, thread, 'native-1');
  assert.equal(thread.chatId, 'c2');
  assert.equal(thread.instanceId, 'codex');
  assert.equal(thread.driver, 'codex');
  assert.equal(thread.permission, 'supervised');
  assert.equal(thread.directory, '/w');
  assert.equal(thread.status, 'idle');
  assert.ok(Number.isFinite(thread.created));
  assert.ok(Number.isFinite(thread.updated));
  assert.equal(record.session, 'native-1');
  assert.equal(record.activeProviderThreadId, thread.id);
  assert.equal(activeProviderThread(record), thread);
});

test('hydrateProviderThreads repairs invalid active ids and handles empty records', () => {
  const record = {
    id: 'c3',
    providerThreads: [
      { id: 'pt1', chatId: 'c3', instanceId: 'opencode', driver: 'opencode', nativeThreadId: null },
      { id: 'pt2', chatId: 'c3', instanceId: 'codex', driver: 'codex', nativeThreadId: null },
    ],
    activeProviderThreadId: 'missing',
  };
  hydrateProviderThreads(record);
  assert.equal(record.activeProviderThreadId, 'pt2');
  assert.equal(activeProviderThread(record).id, 'pt2');

  const empty = { id: 'c4', providerThreads: undefined, activeProviderThreadId: 'stale' };
  assert.deepEqual(hydrateProviderThreads(empty), []);
  assert.equal(empty.activeProviderThreadId, null);
  assert.equal(activeProviderThread(empty), null);
});

test('setProviderThreadNative updates active session alias only for the active thread', () => {
  const record = {
    id: 'c5',
    session: 'old-active',
    providerThreads: [
      { id: 'a', chatId: 'c5', instanceId: 'opencode', driver: 'opencode', nativeThreadId: 'old-active', updated: 1 },
      { id: 'b', chatId: 'c5', instanceId: 'codex', driver: 'codex', nativeThreadId: null, updated: 1 },
    ],
    activeProviderThreadId: 'a',
  };
  const [first, second] = record.providerThreads;
  setProviderThreadNative(record, second, 'native-b');
  assert.equal(second.nativeThreadId, 'native-b');
  assert.equal(record.session, 'old-active');
  setProviderThreadNative(record, first, 'native-a');
  assert.equal(first.nativeThreadId, 'native-a');
  assert.equal(record.session, 'native-a');
});
