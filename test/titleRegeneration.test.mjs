import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Chat } from '../src/engine/chat/index.mjs';

const model = { providerID: 'test', id: 'demo' };

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function until(predicate, timeout = 1000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeout) throw new Error('timed out waiting for title regeneration');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function createHarness(t, { generateText } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'golem-title-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const calls = { prompts: [], generated: [] };
  let listener;
  const adapter = {
    async catalog() {
      return { version: '2.6.4', models: [model] };
    },
    async connectEvents(fn) {
      listener = fn;
      return { close() {} };
    },
    async create() {
      return 'native';
    },
    async select() {},
    async setPermissions() {},
    async active() {
      return false;
    },
    async prompt(session, payload) {
      calls.prompts.push([session, payload]);
    },
    async reply() {},
    async stop() {},
    async remove() {},
    async generateText(input) {
      calls.generated.push(input);
      return generateText ? generateText(input) : 'Login retry fix';
    },
  };
  const chat = new Chat(adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  chat.setAgentPoke({ enabled: false });
  const emit = (type, data) => listener({ type, id: randomUUID(), data });
  return { dir, path, chat, adapter, calls, emit };
}

const assistantReply = (emit, text, sessionID = 'native') => {
  emit('session.text.ended', { sessionID, assistantMessageID: 'a1', ordinal: 0, text });
  emit('session.execution.succeeded', { sessionID });
};

test('auto regeneration after first completed reply uses the chat model and persists', async (t) => {
  const { dir, path, chat, adapter, calls, emit } = await createHarness(t);
  await chat.send({ text: 'Fix the flaky login test', model });
  const id = chat.snapshot().current.id;
  assistantReply(emit, 'Fixed the login retry queue');
  await until(() => chat.records.find((record) => record.id === id)?.title === 'Login retry fix');

  const titleCalls = calls.generated.filter((call) => call.prompt.includes('You name this coding chat'));
  assert.equal(titleCalls.length, 1);
  assert.equal(titleCalls[0].directory, dir);
  assert.deepEqual(titleCalls[0].model, { providerID: 'test', id: 'demo' });
  assert.match(titleCalls[0].prompt, /USER:\nFix the flaky login test/);
  assert.match(titleCalls[0].prompt, /ASSISTANT:\nFixed the login retry queue/);
  const entry = chat.snapshot().history.find((record) => record.id === id);
  assert.equal(entry.title, 'Login retry fix');
  assert.equal(entry.titleRegenerating, false);
  const record = chat.records.find((item) => item.id === id);
  assert.equal(record.titleSource, 'generated');
  chat.close();

  const reopened = new Chat(adapter, path, dir);
  await reopened.init();
  assert.equal(reopened.records.find((item) => item.id === id).title, 'Login retry fix');
  reopened.close();
});

test('manual regeneration works from the user request before an assistant reply', async (t) => {
  const { chat, calls } = await createHarness(t);
  await chat.send({ text: 'Fix the flaky login test', model });
  const id = chat.snapshot().current.id;
  assert.equal(chat.snapshot().titleHasContext, true);
  const outcome = await chat.regenerateTitle(id);
  assert.equal(outcome.status, 'renamed');
  assert.equal(outcome.title, 'Login retry fix');
  assert.equal(calls.generated.length, 1);
  assert.match(calls.generated[0].prompt, /USER:\nFix the flaky login test/);
  assert.doesNotMatch(calls.generated[0].prompt, /ASSISTANT:/);
  assert.equal(chat.records.find((record) => record.id === id).title, 'Login retry fix');
});

test('an empty chat fails manual regeneration and failed turns do not auto-regenerate', async (t) => {
  const { chat, calls, emit } = await createHarness(t);
  assert.equal(chat.snapshot().titleHasContext, false);
  const empty = {
    id: 'empty',
    title: 'New chat',
    titleSource: 'initial',
    directory: chat.current.directory,
    selection: model,
    turns: [],
  };
  chat.records.push(empty);
  let outcome = await chat.regenerateTitle(empty.id);
  assert.equal(outcome.status, 'failed');
  assert.match(outcome.message, /needs a message/);
  assert.equal(calls.generated.length, 0);
  chat.records = chat.records.filter((record) => record.id !== empty.id);

  await chat.send({ text: 'Fix login', model });
  emit('session.execution.failed', { sessionID: 'native', error: { message: 'provider failed' } });
  await until(() => chat.snapshot().busy === false);
  assert.equal(calls.generated.length, 0);
  outcome = await chat.regenerateTitle(chat.snapshot().current.id);
  assert.equal(outcome.status, 'renamed');
  assert.equal(calls.generated.length, 1);
});

test('manual rename blocks auto regeneration and prevents stale overwrite', async (t) => {
  const first = await createHarness(t);
  await first.chat.send({ text: 'Fix login', model });
  const firstId = first.chat.snapshot().current.id;
  first.chat.rename(firstId, 'Manual title');
  assistantReply(first.emit, 'Fixed login');
  await until(() => first.chat.snapshot().busy === false);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(first.calls.generated.filter((call) => call.prompt.includes('You name this coding chat')).length, 0);
  assert.equal(first.chat.records.find((record) => record.id === firstId).title, 'Manual title');

  const pending = deferred();
  const second = await createHarness(t, { generateText: () => pending.promise });
  await second.chat.send({ text: 'Fix login', model });
  const secondId = second.chat.snapshot().current.id;
  assistantReply(second.emit, 'Fixed login');
  await until(
    () => second.chat.snapshot().history.find((record) => record.id === secondId)?.titleRegenerating === true,
  );
  assert.equal(second.chat.requestTitleRegeneration(secondId).status, 'busy');
  second.chat.rename(secondId, 'Manual title');
  pending.resolve('Generated title');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(second.chat.records.find((record) => record.id === secondId).title, 'Manual title');
  assert.equal(second.chat.records.find((record) => record.id === secondId).titleSource, 'manual');
  assert.equal(second.chat.snapshot().history.find((record) => record.id === secondId).titleRegenerating, false);
});

test('failed, empty, unchanged, and removed-chat outcomes keep titles safe', async (t) => {
  let output = () => {
    throw new Error('usage limit');
  };
  const failing = await createHarness(t, {
    generateText: async () => output(),
  });
  await failing.chat.send({ text: 'Fix login', model });
  const failingId = failing.chat.snapshot().current.id;
  failing.chat.rename(failingId, 'Manual title');
  assistantReply(failing.emit, 'Fixed login');
  await until(() => failing.chat.snapshot().busy === false);
  let outcome = await failing.chat.regenerateTitle(failingId);
  assert.equal(outcome.status, 'failed');
  assert.equal(outcome.message, 'usage limit');
  assert.equal(failing.chat.records.find((record) => record.id === failingId).title, 'Manual title');

  output = () => 'New chat';
  outcome = await failing.chat.regenerateTitle(failingId);
  assert.equal(outcome.status, 'failed');
  assert.equal(outcome.message, 'The model returned an empty title.');
  assert.equal(failing.chat.records.find((record) => record.id === failingId).title, 'Manual title');
  output = () => '   ';
  outcome = await failing.chat.regenerateTitle(failingId);
  assert.equal(outcome.status, 'failed');
  assert.equal(outcome.message, 'The model returned an empty title.');

  output = () => 'Manual title';
  outcome = await failing.chat.regenerateTitle(failingId);
  assert.equal(outcome.status, 'unchanged');
  assert.equal(failing.chat.records.find((record) => record.id === failingId).titleSource, 'generated');

  const pending = deferred();
  const removed = await createHarness(t, { generateText: () => pending.promise });
  await removed.chat.send({ text: 'Fix login', model });
  const removedId = removed.chat.snapshot().current.id;
  removed.chat.rename(removedId, 'Manual title');
  assistantReply(removed.emit, 'Fixed login');
  await until(() => removed.chat.snapshot().busy === false);
  const regeneration = removed.chat.regenerateTitle(removedId);
  await until(() => removed.chat.titleRegenerations.size === 1);
  removed.chat.remove(removedId);
  pending.resolve('Stale title');
  outcome = await regeneration;
  assert.equal(outcome.status, 'skipped');
  assert.equal(
    removed.chat.records.some((record) => record.id === removedId),
    false,
  );
});
