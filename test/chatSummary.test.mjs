import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Chat } from '../src/engine/chat/index.mjs';
import { SESSION_SUMMARY_PROMPT } from '../src/engine/chat/summary.mjs';
import { Store } from '../src/engine/storage/index.mjs';

const model = { providerID: 'test', id: 'demo' };
const selection = { providerID: 'test', id: 'demo', variant: 'high' };

async function settleUntil(predicate) {
  for (let index = 0; index < 600 && !predicate(); index += 1) {
    await new Promise((resolveTick) => setTimeout(resolveTick, 0));
  }
}

async function settleMicrotasks(predicate) {
  for (let index = 0; index < 600 && !predicate(); index += 1) {
    await Promise.resolve();
  }
}

const seededTurn = (index, text = 'task ' + index, reply = 'reply ' + index) => ({
  id: 'seed-turn-' + index,
  text,
  attachments: [],
  status: 'completed',
  model: 'Demo',
  created: index + 1,
  finished: index + 2,
  items: [{ id: 'seed-text-' + index, kind: 'text', text: reply }],
});

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'golem-summary-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function makeHarness({ generateText } = {}) {
  const listeners = new Set();
  const calls = { generated: [], prompts: [], creates: [], removes: [] };
  const adapter = {
    async catalog() {
      return { version: '2.6.4', models: [{ ...model, variants: ['high'] }] };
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
      return 'root-session-' + calls.creates.length;
    },
    async remove(id) {
      calls.removes.push(id);
    },
    async select() {},
    async setPermissions() {},
    async active() {
      return false;
    },
    async prompt(...args) {
      calls.prompts.push(args);
      return { data: { id: 'msg_' + calls.prompts.length } };
    },
    async reply() {},
    async stop() {},
  };
  if (generateText) {
    adapter.generateText = async (input) => {
      calls.generated.push(input);
      return generateText(input, calls);
    };
  }
  return {
    adapter,
    calls,
    emit(type, data = {}) {
      for (const listener of [...listeners]) listener({ type, id: crypto.randomUUID(), data });
    },
  };
}

function seedWorkspace(path, dir, options = {}) {
  const root = resolve(dir);
  const store = new Store(path);
  const project = {
    id: crypto.randomUUID(),
    title: 'Work',
    workspaceRoot: root,
    created: 1,
    updated: 1,
  };
  store.saveProject(project);
  store.saveChat({
    id: 'root',
    projectId: project.id,
    directory: root,
    title: options.title ?? 'Main thread',
    updated: 10,
    created: 10,
    session: 'root-session',
    ...(options.selection ? { selection: options.selection } : {}),
    ...(options.summary !== undefined ? { summary: options.summary } : {}),
    ...(options.summaryUpdated !== undefined ? { summaryUpdated: options.summaryUpdated } : {}),
  });
  for (const [index, turn] of (options.turns ?? []).entries()) store.saveTurn('root', turn, index);
  store.setCurrent('root');
  store.setCurrentProject(project.id);
  store.close();
  return { root, project };
}

const completedTurn = (text = 'Fix the login retry queue', reply = 'The login retry queue is fixed.') => ({
  id: 'turn-' + text.length,
  text,
  attachments: [],
  status: 'completed',
  model: 'Demo',
  created: 1,
  finished: 2,
  items: [{ id: 'text-1', kind: 'text', text: reply }],
});

test('regenerateSummary uses the root selection and directory, persists the summary, and builds context', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, { selection, turns: [completedTurn('Fix login', 'Investigating retry queue')] });
  const harness = makeHarness({ generateText: async () => 'The user is fixing the login retry queue.' });
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();

  const result = await chat.regenerateSummary('root');
  assert.deepEqual(
    { status: result.status, summary: result.summary },
    { status: 'updated', summary: 'The user is fixing the login retry queue.' },
  );
  assert.equal(harness.calls.generated.length, 1);
  assert.equal(harness.calls.generated[0].directory, resolve(dir));
  assert.deepEqual(harness.calls.generated[0].model, selection);
  assert.ok(harness.calls.generated[0].prompt.startsWith(SESSION_SUMMARY_PROMPT));
  assert.match(harness.calls.generated[0].prompt, /Original request:\nFix login/);
  assert.match(harness.calls.generated[0].prompt, /Assistant:\nInvestigating retry queue/);
  const record = chat.snapshot().current;
  assert.equal(record.summary, 'The user is fixing the login retry queue.');
  assert.equal(typeof record.summaryUpdated, 'number');
  assert.equal(chat.snapshot().summaryRegenerating, false);

  const stored = new Store(path);
  const saved = stored.load().records.find((entry) => entry.id === 'root');
  stored.close();
  assert.equal(saved.summary, 'The user is fixing the login retry queue.');
  assert.equal(saved.summaryUpdated, record.summaryUpdated);
});

test('auto summary runs immediately for turns 1-5 and waits after turn 5', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, { selection });
  let count = 0;
  const harness = makeHarness({
    generateText: async () => {
      count += 1;
      return 'Summary for turn ' + count + '.';
    },
  });
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  chat.setAgentPoke({ enabled: false });

  for (let turn = 1; turn <= 5; turn += 1) {
    await chat.send({ text: 'user task ' + turn, model });
    harness.emit('session.text.ended', {
      sessionID: 'root-session',
      assistantMessageID: 'a' + turn,
      ordinal: 0,
      text: 'assistant reply ' + turn,
    });
    harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
    await settleUntil(() => harness.calls.generated.length === turn && !chat.snapshot().summaryRegenerating);
    assert.equal(harness.calls.generated.length, turn);
    assert.equal(chat.snapshot().current.summary, 'Summary for turn ' + turn + '.');
  }

  await chat.send({ text: 'user task 6', model });
  harness.emit('session.text.ended', {
    sessionID: 'root-session',
    assistantMessageID: 'a6',
    ordinal: 0,
    text: 'assistant reply 6',
  });
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await new Promise((resolveTick) => setTimeout(resolveTick, 25));
  assert.equal(harness.calls.generated.length, 5);
  assert.equal(chat.snapshot().current.summary, 'Summary for turn 5.');
  assert.equal(chat.snapshot().current.turns.length, 6);
});

test('auto summary after turn 5 waits a full minute of idle and resets on new activity', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, {
    selection,
    turns: [1, 2, 3, 4, 5].map((index) => seededTurn(index)),
  });
  let count = 0;
  const harness = makeHarness({
    generateText: async () => {
      count += 1;
      return 'Idle summary ' + count + '.';
    },
  });
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  chat.setAgentPoke({ enabled: false });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => {
    chat.close();
    t.mock.timers.reset();
  });

  await chat.send({ text: 'user task 6', model });
  harness.emit('session.text.ended', {
    sessionID: 'root-session',
    assistantMessageID: 'a6',
    ordinal: 0,
    text: 'assistant reply 6',
  });
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await settleMicrotasks(() => chat.snapshot().current.turns[5]?.status === 'completed');
  assert.equal(harness.calls.generated.length, 0);

  t.mock.timers.tick(30_000);
  await settleMicrotasks(() => harness.calls.generated.length > 0);
  assert.equal(harness.calls.generated.length, 0);

  await chat.send({ text: 'user task 7', model });
  harness.emit('session.text.ended', {
    sessionID: 'root-session',
    assistantMessageID: 'a7',
    ordinal: 0,
    text: 'assistant reply 7',
  });
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await settleMicrotasks(() => chat.snapshot().current.turns[6]?.status === 'completed');
  assert.equal(harness.calls.generated.length, 0);

  t.mock.timers.tick(59_999);
  await settleMicrotasks(() => harness.calls.generated.length > 0);
  assert.equal(harness.calls.generated.length, 0);

  t.mock.timers.tick(1);
  await settleMicrotasks(() => harness.calls.generated.length === 1 && !chat.snapshot().summaryRegenerating);
  assert.equal(harness.calls.generated.length, 1);
  assert.equal(chat.snapshot().current.summary, 'Idle summary 1.');
});

test('manual summary cancels the pending idle refresh and the next activity waits again', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, {
    selection,
    turns: [1, 2, 3, 4, 5].map((index) => seededTurn(index)),
  });
  let count = 0;
  const harness = makeHarness({
    generateText: async () => {
      count += 1;
      return 'Summary ' + count + '.';
    },
  });
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  chat.setAgentPoke({ enabled: false });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => {
    chat.close();
    t.mock.timers.reset();
  });

  await chat.send({ text: 'user task 6', model });
  harness.emit('session.text.ended', {
    sessionID: 'root-session',
    assistantMessageID: 'a6',
    ordinal: 0,
    text: 'assistant reply 6',
  });
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await settleMicrotasks(() => chat.snapshot().current.turns[5]?.status === 'completed');
  assert.equal(harness.calls.generated.length, 0);

  t.mock.timers.tick(30_000);
  const manual = await chat.regenerateSummary('root');
  assert.equal(manual.status, 'updated');
  assert.equal(manual.summary, 'Summary 1.');
  assert.equal(harness.calls.generated.length, 1);

  t.mock.timers.tick(120_000);
  await settleMicrotasks(() => harness.calls.generated.length > 1);
  assert.equal(harness.calls.generated.length, 1);

  await chat.send({ text: 'user task 7', model });
  harness.emit('session.text.ended', {
    sessionID: 'root-session',
    assistantMessageID: 'a7',
    ordinal: 0,
    text: 'assistant reply 7',
  });
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await settleMicrotasks(() => chat.snapshot().current.turns[6]?.status === 'completed');
  t.mock.timers.tick(60_000);
  await settleMicrotasks(() => harness.calls.generated.length === 2 && !chat.snapshot().summaryRegenerating);
  assert.equal(harness.calls.generated.length, 2);
  assert.equal(chat.snapshot().current.summary, 'Summary 2.');
});

test('manual summary works while a turn is running without changing the transcript', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, { selection });
  const harness = makeHarness({ generateText: async () => 'The user is running a task.' });
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'run the job', model });
  const beforePrompts = harness.calls.prompts.length;
  const outcome = await chat.regenerateSummary('root');
  assert.equal(outcome.status, 'updated');
  assert.equal(chat.snapshot().current.summary, 'The user is running a task.');
  assert.equal(chat.snapshot().current.turns[0].status, 'running');
  assert.equal(chat.snapshot().current.turns[0].items.length, 0);
  assert.equal(harness.calls.prompts.length, beforePrompts);
  await chat.stop();
});

test('blank threads, unavailable models, missing provider support, and empty replies fail cleanly', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, { selection });
  const withoutGenerate = makeHarness();
  const blank = new Chat(withoutGenerate.adapter, path, dir);
  t.after(() => blank.close());
  await blank.init();
  await blank.refresh();
  const blankOutcome = await blank.regenerateSummary('root');
  assert.deepEqual(blankOutcome, {
    status: 'failed',
    summary: '',
    message: 'This thread needs some conversation before it can be summarized.',
  });
  assert.deepEqual(await blank.regenerateSummary('missing'), {
    status: 'failed',
    summary: '',
    message: 'Chat is unavailable.',
  });

  const dir2 = await tempDir(t);
  const path2 = join(dir2, 'chats.db');
  seedWorkspace(path2, dir2, { selection, turns: [completedTurn()], summary: 'Old summary', summaryUpdated: 99 });
  const noProvider = new Chat(withoutGenerate.adapter, path2, dir2);
  t.after(() => noProvider.close());
  await noProvider.init();
  await noProvider.refresh();
  assert.deepEqual(await noProvider.regenerateSummary('root'), {
    status: 'failed',
    summary: 'Old summary',
    message: 'This provider cannot summarize this thread.',
  });

  const emptyHarness = makeHarness({ generateText: async () => '   \n  ' });
  const empty = new Chat(emptyHarness.adapter, path2, dir2);
  t.after(() => empty.close());
  await empty.init();
  await empty.refresh();
  const emptyOutcome = await empty.regenerateSummary('root');
  assert.equal(emptyOutcome.status, 'failed');
  assert.equal(emptyOutcome.message, 'The model returned an empty summary.');
  assert.equal(empty.snapshot().current.summary, 'Old summary');
  assert.equal(empty.snapshot().current.summaryUpdated, 99);
});

test('stale summary completion after removing the thread is skipped and cannot write', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, { selection, turns: [completedTurn()] });
  let resolveText;
  const harness = makeHarness({
    generateText: () =>
      new Promise((resolve) => {
        resolveText = resolve;
      }),
  });
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  const pending = chat.regenerateSummary('root');
  await settleUntil(() => chat.snapshot().summaryRegenerating === true);
  assert.equal(chat.snapshot().summaryRegenerating, true);
  chat.remove('root');
  resolveText('Late summary that should be ignored.');
  const outcome = await pending;
  assert.equal(outcome.status, 'skipped');
  const stored = new Store(path);
  assert.equal(
    stored.load().records.some((record) => record.summary === 'Late summary that should be ignored.'),
    false,
  );
  stored.close();
});

test('updateNode makes one combined call and updates title and summary atomically', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, {
    selection,
    turns: [completedTurn()],
    title: 'Old title',
    summary: 'Old summary',
    summaryUpdated: 99,
  });
  const harness = makeHarness({
    generateText: async () => JSON.stringify({ title: 'Login retry fix', summary: 'Fixing the login retry queue.' }),
  });
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();

  const result = await chat.updateNode('root');
  assert.equal(result.status, 'updated');
  assert.equal(result.title, 'Login retry fix');
  assert.equal(result.summary, 'Fixing the login retry queue.');
  assert.equal(harness.calls.generated.length, 1);
  assert.match(harness.calls.generated[0].prompt, /"title"/);
  assert.match(harness.calls.generated[0].prompt, /"summary"/);

  const record = chat.records.find((entry) => entry.id === 'root');
  assert.equal(record.title, 'Login retry fix');
  assert.equal(record.titleSource, 'generated');
  assert.equal(record.summary, 'Fixing the login retry queue.');
  assert.equal(typeof record.summaryUpdated, 'number');
  assert.notEqual(record.summaryUpdated, 99);
  assert.equal(chat.snapshot().summaryRegenerating, false);
  assert.equal(chat.snapshot().titleRegenerating, false);
});

test('updateNode works from the user request before an assistant reply', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, {
    selection,
    turns: [
      {
        id: 'turn-user',
        text: 'Fix the login retry queue',
        attachments: [],
        status: 'stopped',
        model: 'Demo',
        created: 1,
        finished: 2,
        items: [],
      },
    ],
    title: 'New chat',
  });
  const harness = makeHarness({
    generateText: async () =>
      JSON.stringify({ title: 'Login retry fix', summary: 'Fixing the login retry queue.' }),
  });
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();

  const result = await chat.updateNode('root');
  assert.equal(result.status, 'updated');
  assert.equal(result.title, 'Login retry fix');
  assert.equal(result.summary, 'Fixing the login retry queue.');
  assert.equal(harness.calls.generated.length, 1);
  assert.match(harness.calls.generated[0].prompt, /Fix the login retry queue/);
  assert.doesNotMatch(harness.calls.generated[0].prompt, /Assistant:/);
});

test('updateNode malformed response leaves old title and summary untouched', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, {
    selection,
    turns: [completedTurn()],
    title: 'Old title',
    summary: 'Old summary',
    summaryUpdated: 99,
  });
  const harness = makeHarness({ generateText: async () => '{"title":"Only a title"}' });
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();

  const result = await chat.updateNode('root');
  assert.equal(result.status, 'failed');
  assert.match(result.message, /Could not update/);
  const record = chat.records.find((entry) => entry.id === 'root');
  assert.equal(record.title, 'Old title');
  assert.equal(record.summary, 'Old summary');
  assert.equal(record.summaryUpdated, 99);
  assert.equal(harness.calls.generated.length, 1);
  assert.equal(chat.snapshot().summaryRegenerating, false);
  assert.equal(chat.snapshot().titleRegenerating, false);
});

test('updateNode guards overlap and exposes combined loading flags', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, { selection, turns: [completedTurn()] });
  let resolveText;
  const harness = makeHarness({
    generateText: () =>
      new Promise((resolve) => {
        resolveText = resolve;
      }),
  });
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();

  const pending = chat.updateNode('root');
  await settleUntil(() => chat.snapshot().summaryRegenerating === true);
  assert.equal(chat.snapshot().summaryRegenerating, true);
  assert.equal(chat.snapshot().titleRegenerating, true);
  const thread = chat.snapshot().workspace.threads.find((entry) => entry.id === 'root');
  assert.equal(thread.summaryRegenerating, true);
  assert.equal(thread.titleRegenerating, true);
  assert.equal((await chat.updateNode('root')).status, 'busy');
  assert.equal((await chat.regenerateSummary('root')).status, 'busy');
  assert.equal((await chat.regenerateTitle('root')).status, 'busy');
  assert.equal(harness.calls.generated.length, 1);

  resolveText(JSON.stringify({ title: 'Fresh title', summary: 'Fresh summary.' }));
  const result = await pending;
  assert.equal(result.status, 'updated');
  assert.equal(chat.snapshot().summaryRegenerating, false);
  assert.equal(chat.snapshot().titleRegenerating, false);
  assert.equal(harness.calls.generated.length, 1);
});
