import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CLOSE_INTERRUPTION, CONTINUATION_PROMPT } from '../src/engine/chat/index.mjs';
import { withRuntimeInstructions } from '../src/engine/chat/runtimeInstructions.mjs';
import { Store } from '../src/engine/storage/index.mjs';
import { PROVIDER_ERROR_CODES, createChatHarness, providerError } from './helpers/providerHarness.mjs';

const model = { providerID: 'test', id: 'demo' };

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function settleUntil(predicate) {
  for (let index = 0; index < 200 && !predicate(); index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'golem-recovery-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, path: join(dir, 'chats.db') };
}

async function startInterruptedTurn(t) {
  const { dir, path } = await tempDir(t);
  const first = createChatHarness({
    path,
    directory: dir,
    models: [model],
    nextNativeId: (_input, count) => (count === 1 ? 'native' : 'native-' + count),
  });
  await first.chat.init();
  await first.chat.refresh();
  await first.chat.send({ text: 'long task', model });
  first.emit('text.completed', { textId: 'a:0', text: 'partial' });
  first.chat.interruptForClose();
  first.chat.close();
  return { dir, path, first };
}

function openHarness(path, dir, options = {}) {
  return createChatHarness({
    path,
    directory: dir,
    models: [model],
    nextNativeId: (_input, count) => (count === 1 ? 'native' : 'native-' + count),
    ...options,
  });
}

test('graceful close marks an active turn interrupted and reopening continues the same session', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const persisted = new Store(path);
  const savedChat = persisted.load().records[0];
  assert.equal(savedChat.turns[0].status, 'interrupted');
  assert.equal(savedChat.turns[0].error, CLOSE_INTERRUPTION);
  assert.equal(savedChat.turns[0].resumeAttempts, 0);
  assert.equal(savedChat.turns[0].items.find((item) => item.id === 'a:0').text, 'partial');
  persisted.close();

  const second = openHarness(path, dir);
  await second.chat.init();
  assert.equal(second.chat.snapshot().resuming, true);
  assert.equal(second.chat.snapshot().busy, true);
  assert.equal(second.chat.snapshot().current.turns[0].status, 'interrupted');
  await second.chat.refresh();
  await settleUntil(() => second.calls.startTurn.length === 1);
  assert.equal(second.calls.startTurn.length, 1);
  assert.equal(second.calls.startTurn[0].nativeThreadId, 'native');
  assert.equal(second.calls.startTurn[0].message.text, withRuntimeInstructions(CONTINUATION_PROMPT));
  assert.equal(second.calls.openThread.length, 0);
  const resumingTurn = second.chat.snapshot().current.turns[0];
  assert.equal(resumingTurn.status, 'running');
  assert.equal(resumingTurn.resumeAttempts, 1);
  assert.equal(resumingTurn.text, 'long task');
  assert.equal(
    resumingTurn.items.some((item) => item.kind === 'notice'),
    true,
  );

  second.emit('text.completed', { textId: 'b:0', text: 'finished' });
  second.emit('turn.completed', { status: 'completed' });
  await settleUntil(() => second.chat.snapshot().current.turns[0].status === 'completed');
  const turn = second.chat.snapshot().current.turns[0];
  assert.equal(turn.status, 'completed');
  assert.equal(turn.error, undefined);
  assert.equal(turn.text, 'long task');
  assert.equal(turn.resumeAttempts, 1);
  assert.equal(second.chat.snapshot().current.turns.length, 1);
  assert.deepEqual(
    turn.items.filter((item) => item.kind === 'notice').map((item) => item.text),
    ['Resumed after GolemCode closed'],
  );
  assert.equal(turn.items.find((item) => item.id === 'a:0').text, 'partial');
  assert.equal(turn.items.find((item) => item.id === 'b:0').text, 'finished');
  second.chat.close();

  const third = openHarness(path, dir);
  const reopened = third.chat;
  await reopened.init();
  assert.equal(reopened.snapshot().resuming, false);
  await reopened.refresh();
  await settleUntil(() => third.calls.catalog.length > 0);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(third.calls.startTurn.length, 0);
  assert.equal(reopened.snapshot().current.turns[0].status, 'completed');
  reopened.close();
});

test('graceful close resumes every interrupted thread on reopen', async (t) => {
  const { dir, path } = await tempDir(t);
  const first = openHarness(path, dir);
  const chat = first.chat;
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'thread one', model });
  chat.open(null);
  await chat.send({ text: 'thread two', model });
  assert.equal(first.calls.openThread.length, 2);
  chat.interruptForClose();
  chat.close();

  const stored = new Store(path);
  const saved = stored.load();
  assert.equal(saved.records.length, 2);
  assert.equal(
    saved.records.every((record) => record.turns[0].status === 'interrupted'),
    true,
  );
  assert.deepEqual(saved.records.map((record) => record.session).sort(), ['native', 'native-2']);
  const recordIds = saved.records.map((record) => record.id);
  stored.close();

  const second = openHarness(path, dir);
  const reopened = second.chat;
  await reopened.init();
  assert.equal(reopened.snapshot().resuming, true);
  await reopened.refresh();
  await settleUntil(() => second.calls.startTurn.length === 2);
  assert.equal(second.calls.startTurn.length, 2);
  assert.deepEqual(
    second.calls.startTurn
      .map((input) => [input.nativeThreadId, input.message.text])
      .sort(([left], [right]) => left.localeCompare(right)),
    [
      ['native', withRuntimeInstructions(CONTINUATION_PROMPT)],
      ['native-2', withRuntimeInstructions(CONTINUATION_PROMPT)],
    ].sort(([left], [right]) => left.localeCompare(right)),
  );
  assert.equal(second.calls.openThread.length, 0);
  for (const record of reopened.records) {
    second.emit('turn.completed', { status: 'completed' }, { threadId: record.id });
  }
  await settleUntil(() => reopened.snapshot().history.every((entry) => !entry.busy));
  for (const record of reopened.records) {
    assert.equal(record.turns[0].status, 'completed');
    assert.equal(record.turns[0].resumeAttempts, 1);
  }
  assert.equal(recordIds.length, 2);
  reopened.close();
});

test('crash hydration converts stored running turns to interrupted and resumes on ready refresh', async (t) => {
  const { dir, path } = await tempDir(t);
  const first = openHarness(path, dir);
  const chat = first.chat;
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'crash task', model });
  first.emit('tool.started', { toolId: 'tool:native:call_1', name: 'bash' });
  await chat.send({ text: 'steer', model, mode: 'steer' });
  chat.close();

  const raw = new Store(path);
  assert.equal(raw.load().records[0].turns[0].status, 'running');
  raw.close();

  const second = openHarness(path, dir);
  const reopened = second.chat;
  await reopened.init();
  const turn = reopened.snapshot().current.turns[0];
  assert.equal(turn.status, 'interrupted');
  assert.equal(turn.error, CLOSE_INTERRUPTION);
  assert.equal(turn.resumeAttempts, 0);
  assert.equal(turn.items.find((item) => item.kind === 'tool').status, 'stopped');
  assert.equal(turn.items.find((item) => item.kind === 'steer').status, 'cancelled');
  assert.equal(reopened.snapshot().resuming, true);
  await reopened.refresh();
  await settleUntil(() => second.calls.startTurn.length === 1);
  assert.equal(second.calls.startTurn.length, 1);
  assert.equal(second.calls.startTurn[0].message.text, withRuntimeInstructions(CONTINUATION_PROMPT));
  assert.equal(second.calls.openThread.length, 0);
  second.emit('turn.completed', { status: 'completed' });
  await settleUntil(() => reopened.snapshot().current.turns[0].status === 'completed');
  assert.equal(reopened.snapshot().current.turns[0].resumeAttempts, 1);
  reopened.close();
});

test('resume appends output to the same turn and continues again after another interruption', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const second = openHarness(path, dir);
  let chat = second.chat;
  await chat.init();
  await chat.refresh();
  await settleUntil(() => second.calls.startTurn.length === 1);
  second.emit('text.completed', { textId: 'b:0', text: 'more partial' });
  chat.interruptForClose();
  chat.close();

  const stored = new Store(path);
  assert.equal(stored.load().records[0].turns[0].status, 'interrupted');
  assert.equal(stored.load().records[0].turns[0].resumeAttempts, 1);
  stored.close();

  const third = openHarness(path, dir);
  chat = third.chat;
  await chat.init();
  assert.equal(chat.snapshot().current.turns[0].resumeAttempts, 1);
  await chat.refresh();
  await settleUntil(() => third.calls.startTurn.length === 1);
  assert.equal(third.calls.startTurn[0].message.text, withRuntimeInstructions(CONTINUATION_PROMPT));
  third.emit('turn.completed', { status: 'completed' });
  await settleUntil(() => chat.snapshot().current.turns[0].status === 'completed');
  const turn = chat.snapshot().current.turns[0];
  assert.equal(turn.status, 'completed');
  assert.equal(turn.resumeAttempts, 2);
  assert.equal(chat.snapshot().current.turns.length, 1);
  assert.equal(turn.text, 'long task');
  assert.equal(turn.items.filter((item) => item.kind === 'notice').length, 2);
  chat.close();
});

test('queued messages stay paused through recovery and wait for explicit resume', async (t) => {
  const { dir, path } = await tempDir(t);
  const first = openHarness(path, dir);
  const chat = first.chat;
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'long task', model });
  const queued = await chat.send({ text: 'later follow-up', model, mode: 'queue' });
  chat.interruptForClose();
  chat.close();

  const stored = new Store(path);
  assert.equal(stored.load().records[0].queueHeld, true);
  assert.equal(stored.load().records[0].queue[0].id, queued.id);
  stored.close();

  const second = openHarness(path, dir);
  const reopened = second.chat;
  await reopened.init();
  assert.equal(reopened.snapshot().current.queueHeld, true);
  await reopened.refresh();
  await settleUntil(() => second.calls.startTurn.length === 1);
  assert.equal(second.calls.startTurn.length, 1);
  assert.equal(second.calls.startTurn[0].message.text, withRuntimeInstructions(CONTINUATION_PROMPT));
  assert.equal(reopened.snapshot().current.queue.length, 1);
  second.emit('turn.completed', { status: 'completed' });
  await settleUntil(() => reopened.snapshot().current.turns[0].status === 'completed');
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(second.calls.startTurn.length, 1);
  assert.equal(reopened.snapshot().current.queue.length, 1);
  assert.equal(reopened.snapshot().current.queueHeld, true);

  await reopened.sendQueuedNow(queued.id);
  assert.equal(second.calls.startTurn.length, 2);
  assert.match(second.calls.startTurn[1].message.text, /later follow-up/);
  assert.equal(reopened.snapshot().current.queueHeld, false);
  assert.equal(reopened.snapshot().current.queue.length, 0);
  reopened.close();
});

test('refresh twice while resuming does not duplicate the continuation', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const gate = deferred();
  const second = openHarness(path, dir, { startTurnGate: gate.promise });
  const chat = second.chat;
  await chat.init();
  const firstRefresh = chat.refresh();
  const secondRefresh = chat.refresh();
  await Promise.all([firstRefresh, secondRefresh]);
  await settleUntil(() => second.calls.startTurn.length === 1);
  assert.equal(second.calls.startTurn.length, 1);
  gate.resolve();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(second.calls.startTurn.length, 1);
  second.emit('turn.completed', { status: 'completed' });
  await settleUntil(() => chat.snapshot().current.turns[0].status === 'completed');
  assert.equal(second.calls.startTurn.length, 1);
  chat.close();
});

test('completed or stopped latest turns are not auto-resumed', async (t) => {
  const { dir, path } = await tempDir(t);
  const first = openHarness(path, dir);
  const chat = first.chat;
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'done', model });
  first.emit('turn.completed', { status: 'completed' });
  await settleUntil(() => chat.snapshot().current.turns[0].status === 'completed');
  chat.close();

  const second = openHarness(path, dir);
  const reopened = second.chat;
  await reopened.init();
  assert.equal(reopened.snapshot().resuming, false);
  await reopened.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(second.calls.startTurn.length, 0);
  reopened.close();
});

test('resume is not steerable until the continuation prompt is dispatched', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const activeGate = deferred();
  const second = openHarness(path, dir, { activeGate: activeGate.promise });
  const chat = second.chat;
  await chat.init();
  await chat.refresh();
  await settleUntil(() => second.calls.isThreadActive.length === 1);
  assert.equal(chat.snapshot().resuming, true);
  assert.equal(chat.snapshot().canSteer, false);
  const queued = await chat.send({ text: 'follow up', model, mode: 'steer' });
  assert.equal(queued.queued, true);
  assert.equal(second.calls.steer.length, 0);
  assert.equal(chat.snapshot().current.queue.length, 1);
  activeGate.resolve();
  await settleUntil(() => second.calls.startTurn.length === 1);
  assert.equal(chat.snapshot().canSteer, true);
  second.emit('turn.completed', { status: 'completed' });
  await settleUntil(() => chat.snapshot().current.turns[0].status === 'completed');
  assert.equal(chat.snapshot().current.queue.length, 1);
  assert.equal(second.calls.startTurn.length, 1);
  assert.equal(chat.snapshot().current.queueHeld, true);
  chat.close();
});

test('stop cancels a pending startup resume and never prompts', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const second = openHarness(path, dir);
  let chat = second.chat;
  await chat.init();
  assert.equal(chat.snapshot().resuming, true);
  await chat.stop();
  assert.equal(chat.snapshot().resuming, false);
  assert.equal(chat.snapshot().busy, false);
  assert.equal(chat.snapshot().current.turns[0].status, 'stopped');
  assert.equal(chat.snapshot().current.turns[0].error, undefined);
  await chat.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(second.calls.startTurn.length, 0);
  chat.close();

  const third = openHarness(path, dir);
  chat = third.chat;
  await chat.init();
  assert.equal(chat.snapshot().resuming, false);
  await chat.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(third.calls.startTurn.length, 0);
  assert.equal(chat.snapshot().current.turns[0].status, 'stopped');
  chat.close();
});

test('stop during an active resume calls provider.stop and prevents next-launch resume', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const promptGate = deferred();
  const second = openHarness(path, dir, { startTurnGate: promptGate.promise });
  let chat = second.chat;
  await chat.init();
  await chat.refresh();
  await settleUntil(() => second.calls.startTurn.length === 1);
  await chat.stop();
  assert.equal(second.calls.stop.length, 1);
  assert.equal(second.calls.stop[0].nativeThreadId, 'native');
  assert.equal(chat.snapshot().current.turns[0].status, 'stopped');
  assert.equal(chat.snapshot().resuming, false);
  assert.equal(chat.snapshot().busy, false);
  promptGate.resolve();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(chat.snapshot().current.turns[0].status, 'stopped');
  chat.close();

  const third = openHarness(path, dir);
  chat = third.chat;
  await chat.init();
  assert.equal(chat.snapshot().resuming, false);
  await chat.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(third.calls.startTurn.length, 0);
  chat.close();
});

test('missing session fails without creating a new session', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const second = openHarness(path, dir, {
    startTurnError: () => providerError(PROVIDER_ERROR_CODES.NOT_FOUND, 'missing thread'),
  });
  let chat = second.chat;
  await chat.init();
  await chat.refresh();
  await settleUntil(() => chat.snapshot().current.turns[0].status === 'failed');
  const turn = chat.snapshot().current.turns[0];
  assert.equal(turn.status, 'failed');
  assert.equal(turn.error, 'The provider could not find this session to continue.');
  assert.equal(second.calls.openThread.length, 0);
  assert.equal(second.calls.startTurn.length, 1);
  assert.equal(second.calls.stop.length, 0);
  chat.close();

  const third = openHarness(path, dir);
  chat = third.chat;
  await chat.init();
  assert.equal(chat.snapshot().resuming, false);
  await chat.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(third.calls.startTurn.length, 0);
  chat.close();
});

test('active session fails without stopping or duplicating the prompt', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const second = openHarness(path, dir, { active: true });
  const chat = second.chat;
  await chat.init();
  await chat.refresh();
  await settleUntil(() => chat.snapshot().current.turns[0].status === 'failed');
  const turn = chat.snapshot().current.turns[0];
  assert.equal(turn.status, 'failed');
  assert.equal(turn.error, 'This chat is still running. Review it before trying again.');
  assert.equal(second.calls.stop.length, 0);
  assert.equal(second.calls.startTurn.length, 0);
  assert.equal(second.calls.openThread.length, 0);
  await chat.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(second.calls.startTurn.length, 0);
  chat.close();
});

test('unavailable model fails without prompting', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const second = openHarness(path, dir, {
    models: [{ providerID: 'test', id: 'replacement' }],
  });
  const chat = second.chat;
  await chat.init();
  await chat.refresh();
  await settleUntil(() => chat.snapshot().current.turns[0].status === 'failed');
  const turn = chat.snapshot().current.turns[0];
  assert.equal(turn.status, 'failed');
  assert.equal(turn.error, 'The model used by this turn is no longer available.');
  assert.equal(second.calls.startTurn.length, 0);
  assert.equal(second.calls.openThread.length, 0);
  chat.close();
});

test('prompt rejection fails the turn cleanly and persists', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const second = openHarness(path, dir, {
    startTurnError: () => new Error('Provider rejected'),
  });
  let chat = second.chat;
  await chat.init();
  await chat.refresh();
  await settleUntil(() => chat.snapshot().current.turns[0].status === 'failed');
  const turn = chat.snapshot().current.turns[0];
  assert.equal(turn.status, 'failed');
  assert.equal(turn.error, 'Provider rejected');
  assert.equal(second.calls.openThread.length, 0);
  assert.equal(second.calls.startTurn.length, 1);
  chat.close();

  const third = openHarness(path, dir);
  chat = third.chat;
  await chat.init();
  assert.equal(chat.snapshot().resuming, false);
  assert.equal(chat.snapshot().current.turns[0].status, 'failed');
  await chat.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(third.calls.startTurn.length, 0);
  chat.close();
});

test('retry cap stops crash loops after three interrupted continuation attempts', async (t) => {
  const { dir, path } = await tempDir(t);
  const first = openHarness(path, dir);
  let chat = first.chat;
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'long task', model });
  chat.interruptForClose();
  chat.close();

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const next = openHarness(path, dir);
    chat = next.chat;
    await chat.init();
    assert.equal(chat.snapshot().resuming, true);
    await chat.refresh();
    await settleUntil(() => next.calls.startTurn.length === 1);
    assert.equal(next.calls.startTurn.length, 1);
    assert.equal(chat.snapshot().current.turns[0].resumeAttempts, attempt);
    chat.interruptForClose();
    chat.close();
  }

  const fourth = openHarness(path, dir);
  chat = fourth.chat;
  await chat.init();
  assert.equal(chat.snapshot().resuming, false);
  const turn = chat.snapshot().current.turns[0];
  assert.equal(turn.status, 'failed');
  assert.equal(turn.error, 'GolemCode closed while resuming this turn too many times.');
  assert.equal(turn.resumeAttempts, 3);
  await chat.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(fourth.calls.startTurn.length, 0);
  chat.close();
});

test('pending resume blocks context changes and queues follow-ups without draining', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const second = openHarness(path, dir);
  const chat = second.chat;
  await chat.init();
  const before = chat.snapshot();
  const currentChatId = before.current.id;
  const projectId = before.currentProjectId;
  const queued = chat.sendQueuedNow('missing');
  await assert.rejects(queued, /unavailable/);
  assert.throws(() => chat.open(currentChatId), /Stop the running turn before changing chats/);
  assert.throws(() => chat.open(null), /Stop the running turn before changing chats/);
  assert.throws(() => chat.open(null, dir), /Stop the running turn before changing chats/);
  assert.throws(() => chat.openProject(projectId), /Stop the running turn before changing projects/);
  assert.throws(() => chat.remove(currentChatId), /Stop the running turn before deleting this chat/);
  assert.throws(() => chat.deleteProject(projectId), /Stop the running turn before deleting a project/);
  assert.throws(() => chat.pick(model), /Stop the running turn before changing models/);
  await assert.rejects(chat.compact(model), /Stop the current operation/);
  await assert.rejects(chat.setPermission('full-access'), /Stop the running turn before changing permissions/);

  chat.models = [{ ...model, variants: [], images: false }];
  const sendResult = await chat.send({ text: 'queued during pending', model, mode: 'steer' });
  assert.equal(sendResult.queued, true);
  assert.equal(chat.snapshot().current.queue.length, 1);
  assert.equal(chat.snapshot().canSteer, false);
  assert.equal(second.calls.steer.length, 0);
  assert.equal(second.calls.startTurn.length, 0);
  await assert.rejects(chat.sendQueuedNow(sendResult.id), /Wait for the current operation/);
  chat.close();

  const stored = new Store(path);
  const saved = stored.load().records.find((record) => record.id === currentChatId);
  assert.equal(saved.turns[0].status, 'interrupted');
  assert.equal(saved.turns[0].resumeAttempts, 0);
  assert.equal(saved.queueHeld, true);
  stored.close();
});

test('offline refresh keeps pending recovery until a ready refresh succeeds', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const second = openHarness(path, dir, { catalogError: new Error('offline') });
  const chat = second.chat;
  await chat.init();
  await chat.refresh();
  assert.equal(chat.snapshot().connection, 'offline');
  assert.equal(chat.snapshot().resuming, true);
  assert.equal(chat.snapshot().busy, true);
  assert.equal(second.calls.startTurn.length, 0);
  second.state.catalogError = null;
  await chat.refresh();
  await settleUntil(() => second.calls.startTurn.length === 1);
  assert.equal(second.calls.startTurn.length, 1);
  assert.equal(second.calls.startTurn[0].message.text, withRuntimeInstructions(CONTINUATION_PROMPT));
  second.emit('turn.completed', { status: 'completed' });
  await settleUntil(() => chat.snapshot().current.turns[0].status === 'completed');
  chat.close();
});

test('recovery waits for a disabled provider without spending an attempt', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const store = new Store(path);
  store.writeMeta('disabled_provider_instances', '["opencode"]');
  store.close();

  const { chat, calls } = openHarness(path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  assert.equal(calls.startTurn.length, 0);
  const turn = chat.current.turns.at(-1);
  assert.equal(turn.status, 'interrupted');
  assert.equal(turn.resumeAttempts, 0);

  await chat.setProviderEnabled({ instanceId: 'opencode', enabled: true });
  await settleUntil(() => calls.startTurn.length > 0);
  assert.equal(calls.startTurn.length, 1);
  assert.equal(calls.startTurn[0].nativeThreadId, 'native');
});
