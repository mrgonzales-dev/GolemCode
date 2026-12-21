import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Chat, CLOSE_INTERRUPTION, CONTINUATION_PROMPT } from '../src/engine/chat/index.mjs';
import { Store } from '../src/engine/storage/index.mjs';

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

function makeHarness() {
  const listeners = new Set();
  const calls = {
    prompts: [],
    creates: [],
    selects: [],
    permissions: [],
    stops: [],
    cancelInbox: [],
    steers: [],
    active: 0,
    catalog: 0,
  };
  const state = {
    active: false,
    activeGate: null,
    catalogError: null,
    catalogModels: [model],
    selectError: null,
    promptError: null,
    promptGate: null,
    promptStarted: null,
  };
  const adapter = {
    async catalog() {
      calls.catalog += 1;
      if (state.catalogError) throw state.catalogError;
      return { version: '2.6.4', models: state.catalogModels };
    },
    async connectEvents(fn) {
      listeners.add(fn);
      return {
        close() {
          listeners.delete(fn);
        },
      };
    },
    async create(...args) {
      calls.creates.push(args);
      return calls.creates.length === 1 ? 'native' : 'native-' + calls.creates.length;
    },
    async select(...args) {
      calls.selects.push(args);
      if (state.selectError) throw state.selectError;
    },
    async setPermissions(...args) {
      calls.permissions.push(args);
    },
    async active() {
      calls.active += 1;
      if (state.activeGate) await state.activeGate;
      if (state.active instanceof Error) throw state.active;
      return Boolean(state.active);
    },
    async prompt(session, payload) {
      calls.prompts.push([session, payload]);
      state.promptStarted?.();
      if (state.promptGate) await state.promptGate;
      if (state.promptError) throw state.promptError;
    },
    async steer(...args) {
      calls.steers.push(args);
    },
    async cancelInbox(...args) {
      calls.cancelInbox.push(args);
    },
    async reply() {},
    async stop(...args) {
      calls.stops.push(args);
    },
  };
  return {
    adapter,
    calls,
    state,
    emit(type, data = {}) {
      assert.ok(listeners.size, 'expected an event listener');
      for (const listener of [...listeners]) {
        listener({ type, id: crypto.randomUUID(), data: { sessionID: 'native', ...data } });
      }
    },
  };
}

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'golem-recovery-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, path: join(dir, 'chats.db') };
}

async function startInterruptedTurn(t) {
  const { dir, path } = await tempDir(t);
  const first = makeHarness();
  const chat = new Chat(first.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'long task', model });
  first.emit('session.text.ended', { assistantMessageID: 'a', ordinal: 0, text: 'partial' });
  chat.interruptForClose();
  chat.close();
  return { dir, path, first };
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

  const second = makeHarness();
  const chat = new Chat(second.adapter, path, dir);
  await chat.init();
  assert.equal(chat.snapshot().resuming, true);
  assert.equal(chat.snapshot().busy, true);
  assert.equal(chat.snapshot().current.turns[0].status, 'interrupted');
  await chat.refresh();
  await settleUntil(() => second.calls.prompts.length === 1);
  assert.equal(second.calls.prompts.length, 1);
  assert.equal(second.calls.prompts[0][0], 'native');
  assert.deepEqual(second.calls.prompts[0][1], { text: CONTINUATION_PROMPT });
  assert.equal(second.calls.creates.length, 0);
  assert.equal(second.calls.selects[0][0], 'native');
  assert.equal(second.calls.permissions[0][0], 'native');
  assert.equal(second.calls.steers.filter(([session]) => session === 'native').length, 0);
  const resumingTurn = chat.snapshot().current.turns[0];
  assert.equal(resumingTurn.status, 'running');
  assert.equal(resumingTurn.resumeAttempts, 1);
  assert.equal(resumingTurn.text, 'long task');
  assert.equal(
    resumingTurn.items.some((item) => item.kind === 'notice'),
    true,
  );

  second.emit('session.text.ended', { assistantMessageID: 'b', ordinal: 0, text: 'finished' });
  second.emit('session.execution.succeeded');
  await settleUntil(() => chat.snapshot().current.turns[0].status === 'completed');
  const turn = chat.snapshot().current.turns[0];
  assert.equal(turn.status, 'completed');
  assert.equal(turn.error, undefined);
  assert.equal(turn.text, 'long task');
  assert.equal(turn.resumeAttempts, 1);
  assert.equal(chat.snapshot().current.turns.length, 1);
  assert.deepEqual(
    turn.items.filter((item) => item.kind === 'notice').map((item) => item.text),
    ['Resumed after GolemCode closed'],
  );
  assert.equal(turn.items.find((item) => item.id === 'a:0').text, 'partial');
  assert.equal(turn.items.find((item) => item.id === 'b:0').text, 'finished');
  chat.close();

  const third = makeHarness();
  const reopened = new Chat(third.adapter, path, dir);
  await reopened.init();
  assert.equal(reopened.snapshot().resuming, false);
  await reopened.refresh();
  await settleUntil(() => third.calls.catalog > 0);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(third.calls.prompts.length, 0);
  assert.equal(reopened.snapshot().current.turns[0].status, 'completed');
  reopened.close();
});

test('graceful close resumes every interrupted thread on reopen', async (t) => {
  const { dir, path } = await tempDir(t);
  const first = makeHarness();
  const chat = new Chat(first.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'thread one', model });
  chat.open(null);
  await chat.send({ text: 'thread two', model });
  assert.equal(first.calls.creates.length, 2);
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
  stored.close();

  const second = makeHarness();
  const reopened = new Chat(second.adapter, path, dir);
  await reopened.init();
  assert.equal(reopened.snapshot().resuming, true);
  await reopened.refresh();
  await settleUntil(() => second.calls.prompts.length === 2);
  assert.equal(second.calls.prompts.length, 2);
  assert.deepEqual(
    second.calls.prompts
      .map(([session, payload]) => [session, payload.text])
      .sort(([left], [right]) => left.localeCompare(right)),
    [
      ['native', CONTINUATION_PROMPT],
      ['native-2', CONTINUATION_PROMPT],
    ].sort(([left], [right]) => left.localeCompare(right)),
  );
  assert.equal(second.calls.creates.length, 0);
  second.emit('session.execution.succeeded', { sessionID: 'native' });
  second.emit('session.execution.succeeded', { sessionID: 'native-2' });
  await settleUntil(() => reopened.snapshot().history.every((entry) => !entry.busy));
  for (const record of reopened.records) {
    assert.equal(record.turns[0].status, 'completed');
    assert.equal(record.turns[0].resumeAttempts, 1);
  }
  reopened.close();
});

test('crash hydration converts stored running turns to interrupted and resumes on ready refresh', async (t) => {
  const { dir, path } = await tempDir(t);
  const first = makeHarness();
  const chat = new Chat(first.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'crash task', model });
  first.emit('session.tool.input.started', { id: 'call_1', name: 'bash' });
  await chat.send({ text: 'steer', model, mode: 'steer' });
  chat.close();

  const raw = new Store(path);
  assert.equal(raw.load().records[0].turns[0].status, 'running');
  raw.close();

  const second = makeHarness();
  const reopened = new Chat(second.adapter, path, dir);
  await reopened.init();
  const turn = reopened.snapshot().current.turns[0];
  assert.equal(turn.status, 'interrupted');
  assert.equal(turn.error, CLOSE_INTERRUPTION);
  assert.equal(turn.resumeAttempts, 0);
  assert.equal(turn.items.find((item) => item.kind === 'tool').status, 'stopped');
  assert.equal(turn.items.find((item) => item.kind === 'steer').status, 'cancelled');
  assert.equal(reopened.snapshot().resuming, true);
  await reopened.refresh();
  await settleUntil(() => second.calls.prompts.length === 1);
  assert.equal(second.calls.prompts.length, 1);
  assert.equal(second.calls.prompts[0][1].text, CONTINUATION_PROMPT);
  assert.equal(second.calls.creates.length, 0);
  second.emit('session.execution.succeeded');
  await settleUntil(() => reopened.snapshot().current.turns[0].status === 'completed');
  assert.equal(reopened.snapshot().current.turns[0].resumeAttempts, 1);
  reopened.close();
});

test('resume appends output to the same turn and continues again after another interruption', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const second = makeHarness();
  let chat = new Chat(second.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await settleUntil(() => second.calls.prompts.length === 1);
  second.emit('session.text.ended', { assistantMessageID: 'b', ordinal: 0, text: 'more partial' });
  chat.interruptForClose();
  chat.close();

  const stored = new Store(path);
  assert.equal(stored.load().records[0].turns[0].status, 'interrupted');
  assert.equal(stored.load().records[0].turns[0].resumeAttempts, 1);
  stored.close();

  const third = makeHarness();
  chat = new Chat(third.adapter, path, dir);
  await chat.init();
  assert.equal(chat.snapshot().current.turns[0].resumeAttempts, 1);
  await chat.refresh();
  await settleUntil(() => third.calls.prompts.length === 1);
  assert.equal(third.calls.prompts[0][1].text, CONTINUATION_PROMPT);
  third.emit('session.execution.succeeded');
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
  const first = makeHarness();
  const chat = new Chat(first.adapter, path, dir);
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

  const second = makeHarness();
  const reopened = new Chat(second.adapter, path, dir);
  await reopened.init();
  assert.equal(reopened.snapshot().current.queueHeld, true);
  await reopened.refresh();
  await settleUntil(() => second.calls.prompts.length === 1);
  assert.equal(second.calls.prompts.length, 1);
  assert.equal(second.calls.prompts[0][1].text, CONTINUATION_PROMPT);
  assert.equal(reopened.snapshot().current.queue.length, 1);
  second.emit('session.execution.succeeded');
  await settleUntil(() => reopened.snapshot().current.turns[0].status === 'completed');
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(second.calls.prompts.length, 1);
  assert.equal(reopened.snapshot().current.queue.length, 1);
  assert.equal(reopened.snapshot().current.queueHeld, true);

  await reopened.sendQueuedNow(queued.id);
  assert.equal(second.calls.prompts.length, 2);
  assert.match(second.calls.prompts[1][1].text, /later follow-up/);
  assert.equal(reopened.snapshot().current.queueHeld, false);
  assert.equal(reopened.snapshot().current.queue.length, 0);
  reopened.close();
});

test('refresh twice while resuming does not duplicate the continuation', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const second = makeHarness();
  const gate = deferred();
  second.state.promptGate = gate.promise;
  const chat = new Chat(second.adapter, path, dir);
  await chat.init();
  const firstRefresh = chat.refresh();
  const secondRefresh = chat.refresh();
  await Promise.all([firstRefresh, secondRefresh]);
  await settleUntil(() => second.calls.prompts.length === 1);
  assert.equal(second.calls.prompts.length, 1);
  gate.resolve();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(second.calls.prompts.length, 1);
  second.emit('session.execution.succeeded');
  await settleUntil(() => chat.snapshot().current.turns[0].status === 'completed');
  assert.equal(second.calls.prompts.length, 1);
  chat.close();
});

test('completed or stopped latest turns are not auto-resumed', async (t) => {
  const { dir, path } = await tempDir(t);
  const first = makeHarness();
  const chat = new Chat(first.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'done', model });
  first.emit('session.execution.succeeded');
  await settleUntil(() => chat.snapshot().current.turns[0].status === 'completed');
  chat.close();

  const second = makeHarness();
  const reopened = new Chat(second.adapter, path, dir);
  await reopened.init();
  assert.equal(reopened.snapshot().resuming, false);
  await reopened.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(second.calls.prompts.length, 0);
  reopened.close();
});

test('resume is not steerable until the continuation prompt is dispatched', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const second = makeHarness();
  const activeGate = deferred();
  second.state.activeGate = activeGate.promise;
  const chat = new Chat(second.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await settleUntil(() => second.calls.active === 1);
  assert.equal(chat.snapshot().resuming, true);
  assert.equal(chat.snapshot().canSteer, false);
  const queued = await chat.send({ text: 'follow up', model, mode: 'steer' });
  assert.equal(queued.queued, true);
  assert.equal(second.calls.steers.length, 0);
  assert.equal(chat.snapshot().current.queue.length, 1);
  activeGate.resolve();
  await settleUntil(() => second.calls.prompts.length === 1);
  assert.equal(chat.snapshot().canSteer, true);
  second.emit('session.execution.succeeded');
  await settleUntil(() => chat.snapshot().current.turns[0].status === 'completed');
  assert.equal(chat.snapshot().current.queue.length, 1);
  assert.equal(second.calls.prompts.length, 1);
  assert.equal(chat.snapshot().current.queueHeld, true);
  chat.close();
});

test('stop cancels a pending startup resume and never prompts', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const second = makeHarness();
  let chat = new Chat(second.adapter, path, dir);
  await chat.init();
  assert.equal(chat.snapshot().resuming, true);
  await chat.stop();
  assert.equal(chat.snapshot().resuming, false);
  assert.equal(chat.snapshot().busy, false);
  assert.equal(chat.snapshot().current.turns[0].status, 'stopped');
  assert.equal(chat.snapshot().current.turns[0].error, undefined);
  await chat.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(second.calls.prompts.length, 0);
  chat.close();

  const third = makeHarness();
  chat = new Chat(third.adapter, path, dir);
  await chat.init();
  assert.equal(chat.snapshot().resuming, false);
  await chat.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(third.calls.prompts.length, 0);
  assert.equal(chat.snapshot().current.turns[0].status, 'stopped');
  chat.close();
});

test('stop during an active resume calls adapter.stop and prevents next-launch resume', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const second = makeHarness();
  const promptGate = deferred();
  second.state.promptGate = promptGate.promise;
  let chat = new Chat(second.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await settleUntil(() => second.calls.prompts.length === 1);
  const stopping = chat.stop();
  await stopping;
  assert.deepEqual(second.calls.stops, [['native']]);
  assert.equal(chat.snapshot().current.turns[0].status, 'stopped');
  assert.equal(chat.snapshot().resuming, false);
  assert.equal(chat.snapshot().busy, false);
  promptGate.resolve();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(chat.snapshot().current.turns[0].status, 'stopped');
  chat.close();

  const third = makeHarness();
  chat = new Chat(third.adapter, path, dir);
  await chat.init();
  assert.equal(chat.snapshot().resuming, false);
  await chat.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(third.calls.prompts.length, 0);
  chat.close();
});

test('missing session fails without creating a new session', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const second = makeHarness();
  second.state.selectError = Object.assign(new Error('Missing'), { status: 404 });
  let chat = new Chat(second.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await settleUntil(() => chat.snapshot().current.turns[0].status === 'failed');
  const turn = chat.snapshot().current.turns[0];
  assert.equal(turn.status, 'failed');
  assert.equal(turn.error, 'OpenCode could not find this session to continue.');
  assert.equal(second.calls.creates.length, 0);
  assert.equal(second.calls.prompts.length, 0);
  assert.equal(second.calls.stops.length, 0);
  chat.close();

  const third = makeHarness();
  chat = new Chat(third.adapter, path, dir);
  await chat.init();
  assert.equal(chat.snapshot().resuming, false);
  await chat.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(third.calls.prompts.length, 0);
  chat.close();
});

test('active session fails without stopping or duplicating the prompt', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const second = makeHarness();
  second.state.active = true;
  const chat = new Chat(second.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await settleUntil(() => chat.snapshot().current.turns[0].status === 'failed');
  const turn = chat.snapshot().current.turns[0];
  assert.equal(turn.status, 'failed');
  assert.equal(turn.error, 'OpenCode is still running this chat. Review it before trying again.');
  assert.equal(second.calls.stops.length, 0);
  assert.equal(second.calls.prompts.length, 0);
  assert.equal(second.calls.creates.length, 0);
  await chat.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(second.calls.prompts.length, 0);
  chat.close();
});

test('unavailable model fails without prompting', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const second = makeHarness();
  second.state.catalogModels = [{ providerID: 'test', id: 'replacement' }];
  const chat = new Chat(second.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await settleUntil(() => chat.snapshot().current.turns[0].status === 'failed');
  const turn = chat.snapshot().current.turns[0];
  assert.equal(turn.status, 'failed');
  assert.equal(turn.error, 'The model used by this turn is no longer available.');
  assert.equal(second.calls.prompts.length, 0);
  assert.equal(second.calls.creates.length, 0);
  chat.close();
});

test('prompt rejection fails the turn cleanly and persists', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const second = makeHarness();
  second.state.promptError = new Error('Provider rejected');
  let chat = new Chat(second.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await settleUntil(() => chat.snapshot().current.turns[0].status === 'failed');
  const turn = chat.snapshot().current.turns[0];
  assert.equal(turn.status, 'failed');
  assert.equal(turn.error, 'Provider rejected');
  assert.equal(second.calls.creates.length, 0);
  assert.equal(second.calls.prompts.length, 1);
  chat.close();

  const third = makeHarness();
  chat = new Chat(third.adapter, path, dir);
  await chat.init();
  assert.equal(chat.snapshot().resuming, false);
  assert.equal(chat.snapshot().current.turns[0].status, 'failed');
  await chat.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(third.calls.prompts.length, 0);
  chat.close();
});

test('retry cap stops crash loops after three interrupted continuation attempts', async (t) => {
  const { dir, path } = await tempDir(t);
  const first = makeHarness();
  let chat = new Chat(first.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'long task', model });
  chat.interruptForClose();
  chat.close();

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const next = makeHarness();
    chat = new Chat(next.adapter, path, dir);
    await chat.init();
    assert.equal(chat.snapshot().resuming, true);
    await chat.refresh();
    await settleUntil(() => next.calls.prompts.length === 1);
    assert.equal(next.calls.prompts.length, 1);
    assert.equal(chat.snapshot().current.turns[0].resumeAttempts, attempt);
    chat.interruptForClose();
    chat.close();
  }

  const fourth = makeHarness();
  chat = new Chat(fourth.adapter, path, dir);
  await chat.init();
  assert.equal(chat.snapshot().resuming, false);
  const turn = chat.snapshot().current.turns[0];
  assert.equal(turn.status, 'failed');
  assert.equal(turn.error, 'GolemCode closed while resuming this turn too many times.');
  assert.equal(turn.resumeAttempts, 3);
  await chat.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(fourth.calls.prompts.length, 0);
  chat.close();
});

test('pending resume blocks context changes and queues follow-ups without draining', async (t) => {
  const { dir, path } = await startInterruptedTurn(t);
  const second = makeHarness();
  let chat = new Chat(second.adapter, path, dir);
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
  assert.equal(second.calls.steers.length, 0);
  assert.equal(second.calls.prompts.length, 0);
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
  const second = makeHarness();
  second.state.catalogError = new Error('offline');
  const chat = new Chat(second.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  assert.equal(chat.snapshot().connection, 'offline');
  assert.equal(chat.snapshot().resuming, true);
  assert.equal(chat.snapshot().busy, true);
  assert.equal(second.calls.prompts.length, 0);
  second.state.catalogError = null;
  await chat.refresh();
  await settleUntil(() => second.calls.prompts.length === 1);
  assert.equal(second.calls.prompts.length, 1);
  assert.equal(second.calls.prompts[0][1].text, CONTINUATION_PROMPT);
  second.emit('session.execution.succeeded');
  await settleUntil(() => chat.snapshot().current.turns[0].status === 'completed');
  chat.close();
});
