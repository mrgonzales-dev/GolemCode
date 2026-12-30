import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Store } from '../src/engine/storage/index.mjs';
import { createChatHarness } from './helpers/providerHarness.mjs';

const demoModel = { providerID: 'test', id: 'demo', name: 'Demo', variants: [], images: false };
const altModel = { providerID: 'test', id: 'alt', name: 'Alt', variants: [], images: false };

async function settleUntil(predicate) {
  for (let index = 0; index < 400 && !predicate(); index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function seed(path, records, current) {
  const store = new Store(path);
  const projects = new Map();
  for (const chat of records) {
    chat.directory = resolve(chat.directory);
    let project = projects.get(chat.directory);
    if (!project) {
      project = store.listProjects().find((entry) => entry.workspaceRoot === chat.directory);
      if (!project) {
        project = {
          id: crypto.randomUUID(),
          title: chat.directory.split(/[\\/]/).filter(Boolean).at(-1) || 'Workspace',
          workspaceRoot: chat.directory,
          created: 1,
          updated: 1,
        };
        store.saveProject(project);
      }
      projects.set(chat.directory, project);
    }
    chat.projectId = project.id;
    store.saveChat(chat);
    chat.turns.forEach((turn, index) => store.saveTurn(chat.id, turn, index));
  }
  store.setCurrent(current);
  const active = records.find((chat) => chat.id === current);
  if (active) store.setCurrentProject(active.projectId);
  store.close();
}

async function pair(t) {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-pane-actions-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const record = (id, session) => ({
    id,
    directory: dir,
    title: id.toUpperCase(),
    updated: id === 'a' ? 2 : 1,
    session,
    selection: demoModel,
    permission: 'full-access',
    turns: [],
  });
  seed(path, [record('a', 'native-a'), record('b', 'native-b')], 'a');
  const harness = createChatHarness({
    path,
    directory: dir,
    models: [demoModel, altModel],
    nextNativeId: (input) => 'native-' + input.threadId,
  });
  const { chat } = harness;
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  return { dir, path, harness, chat, calls: harness.calls };
}

test('send with chatId starts the targeted thread and omitted chatId stays active', async (t) => {
  const { chat, calls } = await pair(t);
  await chat.send({ text: 'to b', model: demoModel, chatId: 'b' });
  assert.equal(calls.startTurn.length, 1);
  assert.equal(calls.startTurn[0].threadId, 'b');
  assert.equal(calls.startTurn[0].nativeThreadId, 'native-b');
  assert.equal(chat.records.find((record) => record.id === 'b').turns.length, 1);
  assert.equal(chat.records.find((record) => record.id === 'a').turns.length, 0);
  assert.equal(chat.current.id, 'a');

  await chat.send({ text: 'to active', model: demoModel });
  assert.equal(calls.startTurn.length, 2);
  assert.equal(calls.startTurn[1].threadId, 'a');
  assert.equal(calls.startTurn[1].nativeThreadId, 'native-a');
  assert.equal(chat.records.find((record) => record.id === 'a').turns.length, 1);
  assert.equal(chat.records.find((record) => record.id === 'b').turns.length, 1);
});

test('stop targets only the chosen running thread', async (t) => {
  const { chat, calls } = await pair(t);
  await chat.send({ text: 'work a', model: demoModel });
  await chat.send({ text: 'work b', model: demoModel, chatId: 'b' });
  assert.equal(chat.runs.has('a'), true);
  assert.equal(chat.runs.has('b'), true);

  await chat.stop('b');
  assert.equal(chat.runs.has('b'), false);
  assert.equal(chat.runs.has('a'), true);
  assert.equal(chat.records.find((record) => record.id === 'b').turns[0].status, 'stopped');
  assert.equal(chat.records.find((record) => record.id === 'a').turns[0].status, 'running');
  assert.equal(calls.stop.length, 1);
  assert.equal(calls.stop[0].threadId, 'b');
  assert.equal(calls.stop[0].nativeThreadId, 'native-b');

  await chat.stop();
  assert.equal(chat.runs.has('a'), false);
  assert.equal(calls.stop.length, 2);
  assert.equal(calls.stop[1].threadId, 'a');
  assert.equal(calls.stop[1].nativeThreadId, 'native-a');
});

test('pick and permission target chosen thread and persist', async (t) => {
  const { chat, path } = await pair(t);
  const a = chat.records.find((record) => record.id === 'a');
  const b = chat.records.find((record) => record.id === 'b');
  await chat.send({ text: 'work a', model: demoModel });

  chat.pick({ providerID: 'test', id: 'alt' }, 'b');
  assert.equal(b.selection.id, 'alt');
  assert.equal(a.selection.id, 'demo');
  assert.throws(() => chat.pick({ providerID: 'test', id: 'alt' }, 'a'), /running turn/);

  await chat.setPermission('auto-accept-edits', 'b');
  assert.equal(b.permission, 'auto-accept-edits');
  assert.equal(a.permission, 'full-access');
  assert.equal(
    b.providerThreads.find((thread) => thread.id === b.activeProviderThreadId).permission,
    'auto-accept-edits',
  );
  assert.equal(a.providerThreads.find((thread) => thread.id === a.activeProviderThreadId).permission, 'full-access');

  const store = new Store(path);
  const saved = store.load().records;
  const savedA = saved.find((record) => record.id === 'a');
  const savedB = saved.find((record) => record.id === 'b');
  assert.equal(savedA.selection.id, 'demo');
  assert.equal(savedB.selection.id, 'alt');
  assert.equal(savedA.permission, 'full-access');
  assert.equal(savedB.permission, 'auto-accept-edits');
  assert.equal(
    savedB.providerThreads.find((thread) => thread.id === savedB.activeProviderThreadId).permission,
    'auto-accept-edits',
  );
  store.close();
});

test('reply targets permission/form request on chosen thread', async (t) => {
  const { chat, calls, harness } = await pair(t);
  await chat.send({ text: 'work a', model: demoModel });
  await chat.send({ text: 'work b', model: demoModel, chatId: 'b' });
  harness.emit('permission.requested', { request: { id: 'p-a', name: 'shell', resources: ['ls'] } }, { threadId: 'a' });
  harness.emit(
    'permission.requested',
    { request: { id: 'p-b', name: 'shell', resources: ['rm -rf build'] } },
    { threadId: 'b' },
  );

  await chat.reply({ id: 'p-b', decision: 'once', chatId: 'b' });
  assert.equal(calls.respond.length, 1);
  assert.equal(calls.respond[0].requestId, 'p-b');
  assert.equal(calls.respond[0].decision, 'once');
  assert.equal(calls.respond[0].threadId, 'b');
  assert.equal(calls.respond[0].nativeThreadId, 'native-b');
  const a = chat.records.find((record) => record.id === 'a');
  const b = chat.records.find((record) => record.id === 'b');
  assert.equal(a.turns[0].items.find((item) => item.id === 'p-a').status, 'pending');
  assert.equal(b.turns[0].items.find((item) => item.id === 'p-b').status, 'completed');

  harness.emit(
    'question.requested',
    {
      request: {
        id: 'q-b',
        title: 'Question',
        questions: [
          {
            id: 'q',
            header: 'Q',
            question: 'Q?',
            options: [],
            multiSelect: false,
            allowCustomAnswer: true,
            required: true,
          },
        ],
      },
    },
    { threadId: 'b' },
  );
  await chat.reply({ id: 'q-b', answer: { q: 'yes' }, chatId: 'b' });
  assert.equal(calls.respond.length, 2);
  assert.equal(calls.respond[1].requestId, 'q-b');
  assert.deepEqual(calls.respond[1].answers, { q: 'yes' });
  assert.equal(calls.respond[1].threadId, 'b');
  assert.equal(calls.respond[1].nativeThreadId, 'native-b');

  await chat.reply({ id: 'p-a', decision: 'always' });
  assert.equal(calls.respond.length, 3);
  assert.equal(calls.respond[2].requestId, 'p-a');
  assert.equal(calls.respond[2].decision, 'always');
  assert.equal(calls.respond[2].threadId, 'a');
  assert.equal(calls.respond[2].nativeThreadId, 'native-a');
});

test('compact targeted thread uses that thread provider session', async (t) => {
  const { chat, calls, harness } = await pair(t);
  harness.state.compactHandler = async (input) => {
    harness.emit('compaction.started', { reason: 'manual', inputId: input.inputId }, { threadId: input.threadId });
    harness.emit('compaction.completed', { reason: 'manual', inputId: input.inputId }, { threadId: input.threadId });
  };
  await chat.compact(demoModel, 'b');
  assert.equal(calls.compact.length, 1);
  assert.equal(calls.compact[0].threadId, 'b');
  assert.equal(calls.compact[0].nativeThreadId, 'native-b');
  const a = chat.records.find((record) => record.id === 'a');
  const b = chat.records.find((record) => record.id === 'b');
  assert.equal(chat.compactionOf(b)?.status, 'completed');
  assert.equal(chat.compactionOf(a), undefined);
  assert.equal(chat.snapshot().compaction, undefined);
  assert.equal(a.turns.length, 0);
  assert.equal(b.turns.length, 0);
});

test('queue operations target chosen thread', async (t) => {
  const { chat, calls, path } = await pair(t);
  const a = chat.records.find((record) => record.id === 'a');
  const b = chat.records.find((record) => record.id === 'b');
  await chat.send({ text: 'work a', model: demoModel });
  await chat.send({ text: 'work b', model: demoModel, chatId: 'b' });
  const aOne = await chat.send({ text: 'a one', model: demoModel, mode: 'queue' });
  const aTwo = await chat.send({ text: 'a two', model: demoModel, mode: 'queue' });
  const aThree = await chat.send({ text: 'a three', model: demoModel, mode: 'queue' });
  const bOne = await chat.send({ text: 'b one', model: demoModel, mode: 'queue', chatId: 'b' });
  const bTwo = await chat.send({ text: 'b two', model: demoModel, mode: 'queue', chatId: 'b' });

  chat.reorderQueued(aThree.id, aOne.id, 'a');
  assert.deepEqual(
    a.queue.map((item) => item.id),
    [aThree.id, aOne.id, aTwo.id],
  );
  assert.deepEqual(
    b.queue.map((item) => item.id),
    [bOne.id, bTwo.id],
  );

  chat.editQueued(bTwo.id, { text: ' b edited ', attachments: [] }, 'b');
  assert.equal(b.queue[1].text, 'b edited');
  assert.equal(a.queue[0].text, 'a three');

  chat.removeQueued(aTwo.id, 'a');
  assert.deepEqual(
    a.queue.map((item) => item.id),
    [aThree.id, aOne.id],
  );
  assert.deepEqual(
    b.queue.map((item) => item.id),
    [bOne.id, bTwo.id],
  );

  const editing = chat.beginQueuedEdit(aOne.id, 'a');
  assert.equal(editing.id, aOne.id);
  assert.deepEqual(chat.queueEdit, { chatId: 'a', id: aOne.id });
  assert.throws(() => chat.beginQueuedEdit(bOne.id, 'b'), /Finish editing the other queued message first\./);
  chat.cancelQueuedEdit('b');
  assert.deepEqual(chat.queueEdit, { chatId: 'a', id: aOne.id });
  chat.cancelQueuedEdit('a');
  assert.equal(chat.queueEdit, null);

  chat.beginQueuedEdit(bOne.id, 'b');
  await assert.rejects(chat.sendQueuedNow(bOne.id, 'b'), /Finish editing the queued message first\./);
  chat.cancelQueuedEdit('b');
  const sent = await chat.sendQueuedNow(bOne.id, 'b');
  assert.equal(sent.steered, true);
  assert.equal(calls.steer.length, 1);
  assert.equal(calls.steer[0].threadId, 'b');
  assert.equal(calls.steer[0].nativeThreadId, 'native-b');
  assert.match(calls.steer[0].message.text, /b one/);
  assert.deepEqual(
    a.queue.map((item) => item.id),
    [aThree.id, aOne.id],
  );
  assert.deepEqual(
    b.queue.map((item) => item.id),
    [bTwo.id],
  );

  const store = new Store(path);
  const saved = store.load().records;
  const savedA = saved.find((record) => record.id === 'a');
  const savedB = saved.find((record) => record.id === 'b');
  assert.deepEqual(
    savedA.queue.map((item) => item.id),
    [aThree.id, aOne.id],
  );
  assert.deepEqual(
    savedB.queue.map((item) => item.id),
    [bTwo.id],
  );
  assert.equal(savedB.queue[0].text, 'b edited');
  store.close();
});

test('cancelling a queued edit without chatId resumes the selected agent drain', async (t) => {
  const { chat, calls, harness } = await pair(t);
  chat.setAgentPoke({ enabled: false });
  const agent = await chat.spawnAgent({ query: 'agent work', model: demoModel });
  chat.selectAgent(agent.id);
  const queued = await chat.send({ text: 'agent follow-up', model: demoModel, mode: 'queue' });
  chat.beginQueuedEdit(queued.id);
  harness.emit('turn.completed', { status: 'completed' }, { threadId: agent.id });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(calls.startTurn.length, 1);
  chat.cancelQueuedEdit();
  await settleUntil(() => calls.startTurn.length === 2);
  assert.equal(calls.startTurn.length, 2);
  assert.equal(calls.startTurn[1].threadId, agent.id);
  assert.match(calls.startTurn[1].message.text, /agent follow-up/);
});

test('spawnAgent with chatId parents to that thread', async (t) => {
  const { chat, calls, path } = await pair(t);
  const result = await chat.spawnAgent({ query: 'help b', model: demoModel, chatId: 'b' });
  const agent = chat.agents.find((entry) => entry.id === result.id);
  assert.ok(agent);
  assert.equal(agent.parentId, 'b');
  assert.equal(chat.current.id, 'a');
  assert.equal(calls.startTurn.at(-1).threadId, result.id);
  const store = new Store(path);
  const saved = store.load().agents.find((entry) => entry.id === result.id);
  assert.equal(saved.parentId, 'b');
  store.close();
});

test('targeted actions reject an unknown chatId', async (t) => {
  const { chat, calls, harness } = await pair(t);
  harness.state.compactHandler = async () => {};
  await assert.rejects(chat.stop('missing'), /Chat is unavailable\./);
  await assert.rejects(chat.reply({ id: 'p', decision: 'once', chatId: 'missing' }), /Chat is unavailable\./);
  assert.throws(() => chat.pick({ providerID: 'test', id: 'demo' }, 'missing'), /Chat is unavailable\./);
  await assert.rejects(chat.setPermission('full-access', 'missing'), /Chat is unavailable\./);
  await assert.rejects(chat.compact(demoModel, 'missing'), /Chat is unavailable\./);
  assert.throws(() => chat.beginQueuedEdit('q', 'missing'), /Chat is unavailable\./);
  assert.throws(() => chat.removeQueued('q', 'missing'), /Chat is unavailable\./);
  assert.throws(() => chat.editQueued('q', { text: 'x', attachments: [] }, 'missing'), /Chat is unavailable\./);
  assert.throws(() => chat.reorderQueued('q', null, 'missing'), /Chat is unavailable\./);
  await assert.rejects(chat.sendQueuedNow('q', 'missing'), /Chat is unavailable\./);
  await assert.rejects(chat.spawnAgent({ query: 'x', model: demoModel, chatId: 'missing' }), /Chat is unavailable\./);
  assert.equal(calls.stop.length, 0);
  assert.equal(calls.respond.length, 0);
  assert.equal(calls.compact.length, 0);
  assert.equal(chat.runs.size, 0);
});
