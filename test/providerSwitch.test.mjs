import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Chat } from '../src/engine/chat/index.mjs';
import { withRuntimeInstructions } from '../src/engine/chat/runtimeInstructions.mjs';
import { activeProviderThread } from '../src/engine/chat/providerThreads.mjs';
import { ProviderRegistry } from '../src/engine/providers/registry.mjs';
import { createProviderHarness } from './helpers/providerHarness.mjs';

const opencodeModel = { id: 'demo', providerID: 'test', name: 'Demo', variants: [], images: false };
const opencodeSecond = { id: 'demo-2', providerID: 'test', name: 'Demo 2', variants: [], images: false };
const codexModel = { id: 'gpt-6', providerID: 'codex', name: 'GPT-6', variants: [], images: false };

async function settleUntil(predicate) {
  for (let index = 0; index < 600 && !predicate(); index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

async function setup(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-provider-switch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const opencode = createProviderHarness({
    instanceId: 'opencode',
    driver: 'opencode',
    displayName: 'OpenCode',
    models: [opencodeModel, opencodeSecond],
    nextNativeId: 'opencode-native',
    ...options.opencode,
  });
  const codex = createProviderHarness({
    instanceId: 'codex',
    driver: 'codex',
    displayName: 'Codex',
    models: [codexModel],
    nextNativeId: 'codex-native',
    ...options.codex,
  });
  const registry = new ProviderRegistry([opencode.provider, codex.provider]);
  const chat = new Chat(registry, join(dir, 'chats.db'), dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  return { dir, opencode, codex, chat };
}

test('same instance model switch reuses the provider thread without handoff', async (t) => {
  const { opencode, codex, chat } = await setup(t);
  await chat.send({ text: 'first', model: opencodeModel });
  chat.summaryAutoAttempts.add(chat.current.turns[0].id);
  opencode.emit('turn.completed', { status: 'completed' });
  chat.pick(opencodeSecond);
  await chat.send({ text: 'second', model: opencodeSecond });

  assert.equal(opencode.calls.openThread.length, 1);
  assert.equal(opencode.calls.startTurn.length, 2);
  assert.equal(opencode.calls.startTurn[1].nativeThreadId, 'opencode-native');
  assert.equal(opencode.calls.startTurn[1].message.text, withRuntimeInstructions('second'));
  assert.equal(codex.calls.startTurn.length, 0);
  assert.equal(chat.current.providerThreads.length, 1);
  assert.equal(chat.current.turns[0].providerThreadId, chat.current.turns[1].providerThreadId);
});

test('switching provider instance creates a new provider thread and injects prior context', async (t) => {
  const { opencode, codex, chat } = await setup(t);
  await chat.send({ text: 'first request', model: opencodeModel });
  chat.summaryAutoAttempts.add(chat.current.turns[0].id);
  opencode.emit('text.completed', { textId: 'a:0', text: 'first answer' });
  opencode.emit('turn.completed', { status: 'completed' });
  const firstThreadId = chat.current.turns[0].providerThreadId;
  const firstThread = chat.current.providerThreads[0];

  chat.pick(codexModel);
  await chat.send({ text: 'second request', model: codexModel });

  assert.equal(opencode.calls.openThread.length, 1);
  assert.equal(codex.calls.openThread.length, 1);
  assert.equal(codex.calls.startTurn.length, 1);
  assert.equal(codex.calls.startTurn[0].nativeThreadId, 'codex-native');
  const text = codex.calls.startTurn[0].message.text;
  assert.ok(text.startsWith(withRuntimeInstructions('Continue this conversation in a new provider session.')));
  assert.match(text, /first request/);
  assert.match(text, /first answer/);
  assert.match(text, /second request/);
  assert.equal(chat.current.providerThreads.length, 2);
  assert.equal(chat.current.providerThreads[0].id, firstThreadId);
  assert.equal(chat.current.providerThreads[0].nativeThreadId, 'opencode-native');
  assert.equal(chat.current.providerThreads[1].nativeThreadId, 'codex-native');
  const active = activeProviderThread(chat.current);
  assert.equal(active.instanceId, 'codex');
  assert.equal(active.id, chat.current.turns[1].providerThreadId);
  assert.notEqual(chat.current.turns[1].providerThreadId, firstThreadId);
  assert.equal(chat.current.session, 'codex-native');
  assert.equal(firstThread.id, firstThreadId);
});

test('queued message with another provider instance switches and hands off when drained', async (t) => {
  const { opencode, codex, chat } = await setup(t);
  await chat.send({ text: 'first request', model: opencodeModel });
  chat.summaryAutoAttempts.add(chat.current.turns[0].id);
  const queued = await chat.send({ text: 'queued request', model: codexModel, mode: 'queue' });
  assert.equal(queued.queued, true);
  opencode.emit('text.completed', { textId: 'a:0', text: 'first answer' });
  opencode.emit('turn.completed', { status: 'completed' });

  await settleUntil(() => codex.calls.startTurn.length === 1);
  assert.equal(codex.calls.startTurn.length, 1);
  assert.equal(opencode.calls.startTurn.length, 1);
  assert.equal(codex.calls.startTurn[0].nativeThreadId, 'codex-native');
  assert.ok(
    codex.calls.startTurn[0].message.text.startsWith(
      withRuntimeInstructions('Continue this conversation in a new provider session.'),
    ),
  );
  assert.match(codex.calls.startTurn[0].message.text, /first request/);
  assert.match(codex.calls.startTurn[0].message.text, /queued request/);
  assert.equal(chat.current.providerThreads.length, 2);
  assert.equal(activeProviderThread(chat.current).instanceId, 'codex');
  await chat.stop();
});

test('switching while resume pending is rejected without losing active thread', async (t) => {
  const { opencode, chat } = await setup(t);
  await chat.send({ text: 'first', model: opencodeModel });
  chat.summaryAutoAttempts.add(chat.current.turns[0].id);
  opencode.emit('turn.completed', { status: 'completed' });
  const recordId = chat.current.id;
  chat.pendingResumes.add(recordId);
  assert.throws(() => chat.pick(codexModel), /Stop the running turn/);
  assert.equal(activeProviderThread(chat.current).instanceId, 'opencode');
  assert.equal(chat.current.providerThreads.length, 1);
  chat.pendingResumes.delete(recordId);
});

test('switching back to the first provider creates a third thread with handoff', async (t) => {
  const { dir, opencode, codex, chat } = await setup(t);
  await chat.send({ text: 'first request', model: opencodeModel });
  chat.summaryAutoAttempts.add(chat.current.turns[0].id);
  opencode.emit('text.completed', { textId: 'a:0', text: 'first answer' });
  opencode.emit('turn.completed', { status: 'completed' });

  chat.pick(codexModel);
  await chat.send({ text: 'codex request', model: codexModel });
  chat.summaryAutoAttempts.add(chat.current.turns[1].id);
  codex.emit('text.completed', { textId: 'c:0', text: 'codex answer' });
  codex.emit('turn.completed', { status: 'completed' });

  chat.pick(opencodeModel);
  await chat.send({ text: 'back request', model: opencodeModel });

  assert.equal(opencode.calls.openThread.length, 2);
  assert.equal(opencode.calls.startTurn.length, 2);
  assert.equal(opencode.calls.startTurn[1].nativeThreadId, 'opencode-native');
  const text = opencode.calls.startTurn[1].message.text;
  assert.ok(text.startsWith(withRuntimeInstructions('Continue this conversation in a new provider session.')));
  assert.match(text, /codex request/);
  assert.match(text, /codex answer/);
  assert.match(text, /back request/);
  assert.equal(chat.current.providerThreads.length, 3);
  assert.equal(chat.current.providerThreads[2].instanceId, 'opencode');
  assert.equal(activeProviderThread(chat.current).id, chat.current.turns[2].providerThreadId);
  assert.match(dir, /golemcode-provider-switch-/);
});
