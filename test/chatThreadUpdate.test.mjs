import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Chat } from '../src/engine/chat/index.mjs';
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

const json = (title, summary) => JSON.stringify({ summary, title });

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
  const dir = await mkdtemp(join(tmpdir(), 'golem-thread-update-'));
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
    titleSource: options.titleSource ?? 'initial',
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

test('updateThreadSummary makes one summary-first call and persists title and summary atomically', async (t) => {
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
    generateText: async () => json('Login retry fix', 'Fixing the login retry queue.'),
  });
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();

  const result = await chat.updateThreadSummary('root');
  assert.deepEqual(
    { status: result.status, title: result.title, summary: result.summary },
    { status: 'updated', title: 'Login retry fix', summary: 'Fixing the login retry queue.' },
  );
  assert.equal(harness.calls.generated.length, 1);
  assert.equal(harness.calls.generated[0].directory, resolve(dir));
  assert.deepEqual(harness.calls.generated[0].model, selection);
  assert.match(harness.calls.generated[0].prompt, /Write the summary first/);
  assert.match(harness.calls.generated[0].prompt, /Original request:\nFix the login retry queue/);

  const record = chat.records.find((entry) => entry.id === 'root');
  assert.equal(record.title, 'Login retry fix');
  assert.equal(record.titleSource, 'generated');
  assert.equal(record.summary, 'Fixing the login retry queue.');
  assert.equal(typeof record.summaryUpdated, 'number');
  assert.notEqual(record.summaryUpdated, 99);
  assert.equal(chat.snapshot().summaryRegenerating, false);
  assert.equal('titleRegenerating' in chat.snapshot(), false);

  const stored = new Store(path);
  const saved = stored.load().records.find((entry) => entry.id === 'root');
  stored.close();
  assert.equal(saved.title, 'Login retry fix');
  assert.equal(saved.summary, 'Fixing the login retry queue.');
  assert.equal(saved.summaryUpdated, record.summaryUpdated);
});

test('updateThreadSummary works from a user message alone and leaves blank/invalid chats untouched', async (t) => {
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
    generateText: async () => json('Login retry fix', 'Fixing the login retry queue.'),
  });
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();

  const result = await chat.updateThreadSummary('root');
  assert.equal(result.status, 'updated');
  assert.equal(result.title, 'Login retry fix');
  assert.equal(result.summary, 'Fixing the login retry queue.');
  assert.equal(harness.calls.generated.length, 1);
  assert.match(harness.calls.generated[0].prompt, /Fix the login retry queue/);
  assert.doesNotMatch(harness.calls.generated[0].prompt, /Assistant:/);

  const dir2 = await tempDir(t);
  const path2 = join(dir2, 'chats.db');
  seedWorkspace(path2, dir2, { selection, title: 'Blank title' });
  const blank = new Chat(harness.adapter, path2, dir2);
  t.after(() => blank.close());
  await blank.init();
  await blank.refresh();
  assert.deepEqual(await blank.updateThreadSummary('root'), {
    status: 'failed',
    title: 'Blank title',
    summary: '',
    message: 'This thread needs some conversation before it can be updated.',
  });
  assert.deepEqual(await blank.updateThreadSummary('missing'), {
    status: 'failed',
    title: '',
    summary: '',
    message: 'Chat is unavailable.',
  });
  assert.equal(harness.calls.generated.length, 1);
});

test('malformed output and provider/model failures leave title, summary, timestamp, and source unchanged', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, {
    selection,
    turns: [completedTurn()],
    title: 'Old title',
    titleSource: 'generated',
    summary: 'Old summary',
    summaryUpdated: 99,
  });
  let nextOutput = () => '{"summary":"Only a summary"}';
  const harness = makeHarness({
    generateText: async () => {
      const output = nextOutput();
      if (output instanceof Error) throw output;
      return output;
    },
  });
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();

  let result = await chat.updateThreadSummary('root');
  assert.equal(result.status, 'failed');
  assert.match(result.message, /Could not update the thread summary/);
  const unchanged = chat.records.find((entry) => entry.id === 'root');
  assert.deepEqual(
    [unchanged.title, unchanged.titleSource, unchanged.summary, unchanged.summaryUpdated],
    ['Old title', 'generated', 'Old summary', 99],
  );
  assert.equal(harness.calls.generated.length, 1);

  nextOutput = () => new Error('usage limit');
  result = await chat.updateThreadSummary('root');
  assert.equal(result.status, 'failed');
  assert.equal(result.message, 'usage limit');
  assert.deepEqual(
    [unchanged.title, unchanged.titleSource, unchanged.summary, unchanged.summaryUpdated],
    ['Old title', 'generated', 'Old summary', 99],
  );

  const withoutGenerate = makeHarness();
  const noProvider = new Chat(withoutGenerate.adapter, path, dir);
  t.after(() => noProvider.close());
  await noProvider.init();
  await noProvider.refresh();
  result = await noProvider.updateThreadSummary('root');
  assert.deepEqual(result, {
    status: 'failed',
    title: 'Old title',
    summary: 'Old summary',
    message: 'This provider cannot summarize this thread.',
  });

  const dir2 = await tempDir(t);
  const path2 = join(dir2, 'chats.db');
  seedWorkspace(path2, dir2, {
    selection: { providerID: 'test', id: 'missing' },
    turns: [completedTurn()],
    title: 'Old title',
    summary: 'Old summary',
  });
  const unavailable = new Chat(harness.adapter, path2, dir2);
  t.after(() => unavailable.close());
  await unavailable.init();
  await unavailable.refresh();
  result = await unavailable.updateThreadSummary('root');
  assert.deepEqual(result, {
    status: 'failed',
    title: 'Old title',
    summary: 'Old summary',
    message: 'The model used by this thread is no longer available.',
  });
});

test('requestThreadSummaryUpdate returns immediately while generation runs and exposes one loading flag', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, {
    selection,
    turns: [completedTurn()],
    title: 'Old title',
    summary: 'Old summary',
  });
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

  const started = chat.requestThreadSummaryUpdate('root');
  assert.equal(started.status, 'started');
  assert.equal(started.title, 'Old title');
  assert.equal(started.summary, 'Old summary');
  assert.equal(typeof started.requestId, 'string');
  await settleUntil(() => chat.snapshot().summaryRegenerating === true);
  const snapshot = chat.snapshot();
  assert.equal(snapshot.summaryRegenerating, true);
  assert.equal('titleRegenerating' in snapshot, false);
  assert.equal('titleHasContext' in snapshot, false);
  assert.equal(snapshot.history.find((entry) => entry.id === 'root').summaryRegenerating, true);
  assert.equal('titleRegenerating' in snapshot.history.find((entry) => entry.id === 'root'), false);
  const thread = snapshot.workspace.threads.find((entry) => entry.id === 'root');
  assert.equal(thread.summaryRegenerating, true);
  assert.equal(thread.summaryHasContext, true);
  assert.equal('titleRegenerating' in thread, false);
  assert.equal('titleHasContext' in thread, false);

  assert.equal((await chat.updateThreadSummary('root')).status, 'busy');
  assert.equal(chat.requestThreadSummaryUpdate('root').status, 'busy');
  assert.equal(harness.calls.generated.length, 1);

  resolveText(json('Fresh title', 'Fresh summary.'));
  await settleUntil(() => chat.snapshot().summaryRegenerating === false);
  assert.equal(chat.records.find((entry) => entry.id === 'root').title, 'Fresh title');
  assert.equal(chat.records.find((entry) => entry.id === 'root').summary, 'Fresh summary.');
  assert.equal(harness.calls.generated.length, 1);
});

test('auto update generates the first summary immediately and does not refresh on later replies', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, { selection });
  let count = 0;
  const harness = makeHarness({
    generateText: async () => {
      count += 1;
      return json('Title ' + count, 'Summary for turn ' + count + '.');
    },
  });
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  chat.setAgentPoke({ enabled: false });

  await chat.send({ text: 'user task 1', model });
  harness.emit('session.text.ended', {
    sessionID: 'root-session',
    assistantMessageID: 'a1',
    ordinal: 0,
    text: 'assistant reply 1',
  });
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await settleUntil(() => harness.calls.generated.length === 1 && !chat.snapshot().summaryRegenerating);
  assert.equal(harness.calls.generated.length, 1);
  assert.equal(chat.snapshot().current.summary, 'Summary for turn 1.');
  assert.equal(chat.snapshot().current.title, 'Title 1');
  assert.equal(chat.snapshot().current.titleSource, 'generated');

  await chat.send({ text: 'user task 2', model });
  harness.emit('session.text.ended', {
    sessionID: 'root-session',
    assistantMessageID: 'a2',
    ordinal: 0,
    text: 'assistant reply 2',
  });
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await settleUntil(
    () => chat.snapshot().current.turns.length === 2 && chat.snapshot().current.turns[1].status === 'completed',
  );
  await new Promise((resolveTick) => setTimeout(resolveTick, 25));
  assert.equal(harness.calls.generated.length, 1);
  assert.equal(chat.snapshot().current.summary, 'Summary for turn 1.');
  assert.equal(chat.snapshot().current.title, 'Title 1');
});

test('auto update with an existing summary waits for idle, resets on activity, and manual updates cancel the idle timer', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, {
    selection,
    turns: [1, 2, 3, 4, 5].map((index) => seededTurn(index)),
    summary: 'Existing summary.',
    summaryUpdated: 50,
  });
  let count = 0;
  const harness = makeHarness({
    generateText: async () => {
      count += 1;
      return json('Idle title ' + count, 'Idle summary ' + count + '.');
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
  const manual = await chat.updateThreadSummary('root');
  assert.equal(manual.status, 'updated');
  assert.equal(manual.title, 'Idle title 1');
  assert.equal(manual.summary, 'Idle summary 1.');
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
  t.mock.timers.tick(59_999);
  await settleMicrotasks(() => harness.calls.generated.length > 1);
  assert.equal(harness.calls.generated.length, 1);
  t.mock.timers.tick(1);
  await settleMicrotasks(() => harness.calls.generated.length === 2 && !chat.snapshot().summaryRegenerating);
  assert.equal(harness.calls.generated.length, 2);
  assert.equal(chat.snapshot().current.summary, 'Idle summary 2.');
  assert.equal(chat.snapshot().current.title, 'Idle title 2');
});

test('automatic updates arriving during an in-flight update coalesce into one pending idle rerun', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, { selection });
  const gates = [];
  const harness = makeHarness({
    generateText: () =>
      new Promise((resolve) => {
        gates.push(resolve);
      }),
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

  await chat.send({ text: 'first task', model });
  harness.emit('session.text.ended', {
    sessionID: 'root-session',
    assistantMessageID: 'a1',
    ordinal: 0,
    text: 'first reply',
  });
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await settleMicrotasks(() => gates.length === 1 && chat.snapshot().summaryRegenerating);
  await chat.send({ text: 'second task', model });
  harness.emit('session.text.ended', {
    sessionID: 'root-session',
    assistantMessageID: 'a2',
    ordinal: 0,
    text: 'second reply',
  });
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await settleMicrotasks(
    () => chat.snapshot().current.turns.length === 2 && chat.snapshot().current.turns[1].status === 'completed',
  );

  gates[0](json('First title', 'First summary.'));
  await settleMicrotasks(() => !chat.snapshot().summaryRegenerating);
  assert.equal(gates.length, 1);
  assert.equal(chat.snapshot().current.summary, 'First summary.');
  t.mock.timers.tick(60_000);
  await settleMicrotasks(() => gates.length === 2 && chat.snapshot().summaryRegenerating);
  gates[1](json('Second title', 'Second summary.'));
  await settleMicrotasks(
    () => chat.snapshot().current.summary === 'Second summary.' && !chat.snapshot().summaryRegenerating,
  );
  assert.equal(harness.calls.generated.length, 2);
  assert.equal(chat.snapshot().current.title, 'Second title');
});

test('automatic updates preserve a manual rename while an explicit update replaces it', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, { selection });
  let output = json('Generated title', 'Generated summary.');
  const harness = makeHarness({ generateText: async () => output });
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  chat.setAgentPoke({ enabled: false });

  await chat.send({ text: 'first task', model });
  chat.rename('root', 'Manual title');
  harness.emit('session.text.ended', {
    sessionID: 'root-session',
    assistantMessageID: 'a1',
    ordinal: 0,
    text: 'first reply',
  });
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await settleUntil(() => chat.snapshot().current.summary === 'Generated summary.');
  let record = chat.records.find((entry) => entry.id === 'root');
  assert.equal(record.title, 'Manual title');
  assert.equal(record.titleSource, 'manual');
  assert.equal(record.summary, 'Generated summary.');

  output = json('Explicit title', 'Explicit summary.');
  const result = await chat.updateThreadSummary('root');
  assert.equal(result.status, 'updated');
  assert.equal(result.title, 'Explicit title');
  record = chat.records.find((entry) => entry.id === 'root');
  assert.equal(record.title, 'Explicit title');
  assert.equal(record.titleSource, 'generated');
  assert.equal(record.summary, 'Explicit summary.');
});

test('rename during an in-flight update preserves the manual title and still writes the summary', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, {
    selection,
    turns: [completedTurn()],
    title: 'Old title',
    summary: 'Old summary',
  });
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

  const pending = chat.updateThreadSummary('root');
  await settleUntil(() => chat.snapshot().summaryRegenerating === true);
  chat.rename('root', 'Late manual title');
  resolveText(json('Generated title', 'Fresh summary.'));
  const result = await pending;
  assert.equal(result.status, 'updated');
  assert.equal(result.title, 'Late manual title');
  const record = chat.records.find((entry) => entry.id === 'root');
  assert.equal(record.title, 'Late manual title');
  assert.equal(record.titleSource, 'manual');
  assert.equal(record.summary, 'Fresh summary.');
});

test('unchanged output still refreshes summaryUpdated and stale/removed completions cannot write', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, {
    selection,
    turns: [completedTurn()],
    title: 'Same title',
    summary: 'Same summary.',
    summaryUpdated: 99,
  });
  const harness = makeHarness({ generateText: async () => json('Same title', 'Same summary.') });
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  const unchanged = await chat.updateThreadSummary('root');
  assert.equal(unchanged.status, 'unchanged');
  const record = chat.records.find((entry) => entry.id === 'root');
  assert.equal(record.summaryUpdated > 99, true);
  assert.equal(record.titleSource, 'generated');

  let resolveLate;
  const lateHarness = makeHarness({
    generateText: () =>
      new Promise((resolve) => {
        resolveLate = resolve;
      }),
  });
  const removed = new Chat(lateHarness.adapter, path, dir);
  t.after(() => removed.close());
  await removed.init();
  await removed.refresh();
  const pending = removed.updateThreadSummary('root');
  await settleUntil(() => removed.snapshot().summaryRegenerating === true);
  removed.remove('root');
  resolveLate(json('Late title', 'Late summary that should be ignored.'));
  const outcome = await pending;
  assert.equal(outcome.status, 'skipped');
  const stored = new Store(path);
  assert.equal(
    stored.load().records.some((entry) => entry.summary === 'Late summary that should be ignored.'),
    false,
  );
  stored.close();
});
