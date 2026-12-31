import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Chat } from '../src/engine/chat/index.mjs';
import { ProviderRegistry } from '../src/engine/providers/registry.mjs';

const preference = { instanceId: 'codex', providerID: 'codex', id: 'demo', variant: 'high' };
const model = { ...preference, name: 'Demo', variants: ['high'] };

test('new-thread preference validates before saving and survives a restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'golem-provider-default-'));
  const path = join(directory, 'chats.db');
  const create = () =>
    new Chat(
      new ProviderRegistry([{ instanceId: 'codex', catalog: async () => ({ models: [model] }) }]),
      path,
      directory,
    );
  let chat = create();
  try {
    await chat.init();
    await chat.refresh();
    chat.setNewThreadDefault(preference);
    assert.throws(() => chat.setNewThreadDefault({ ...preference, variant: 'unknown' }), /available model/);
    assert.deepEqual(chat.snapshot().newThreadDefault, preference);
    chat.close();
    chat = create();
    await chat.init();
    assert.deepEqual(chat.snapshot().newThreadDefault, preference);
    chat.setNewThreadDefault(null);
    assert.equal(chat.store.getMeta('new_thread_default'), 'null');
  } finally {
    chat.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('a failed catalog replaces ready state and a stale refresh cannot overwrite it', async () => {
  let response = async () => ({ models: [model] });
  const registry = new ProviderRegistry([
    { instanceId: 'codex', catalog: () => response() },
    {
      instanceId: 'opencode',
      catalog: async () => {
        throw new Error('OpenCode unavailable');
      },
    },
  ]);
  const chat = new Chat(registry, ':memory:', tmpdir());
  await chat.refresh();
  assert.equal(chat.connection, 'ready');
  let settle;
  response = () =>
    new Promise((resolve) => {
      settle = resolve;
    });
  const stale = chat.refresh();
  response = async () => {
    throw new Error('Codex unavailable');
  };
  await chat.refresh();
  settle({ models: [model] });
  await stale;
  assert.equal(chat.connection, 'offline');
  assert.deepEqual(chat.models, []);
  assert.deepEqual(
    chat.providers.map((provider) => provider.error),
    ['Codex unavailable', 'OpenCode unavailable'],
  );
});
