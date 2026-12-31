import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Chat, PERMISSION_LEVELS, prepareAttachments } from '../src/engine/chat/index.mjs';
import { withRuntimeInstructions } from '../src/engine/chat/runtimeInstructions.mjs';
import { ProviderRegistry } from '../src/engine/providers/registry.mjs';
import { readEvents, modelCatalog } from '../src/engine/providers/opencode/index.mjs';
import { Store } from '../src/engine/storage/index.mjs';
import {
  PROVIDER_ERROR_CODES,
  createChatHarness,
  createProviderHarness,
  providerError,
} from './helpers/providerHarness.mjs';

function seed(path, data) {
  const store = new Store(path);
  const projectsByRoot = new Map();
  for (const chat of data.records) {
    chat.directory = resolve(chat.directory);
    let project = projectsByRoot.get(chat.directory);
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
      projectsByRoot.set(chat.directory, project);
    }
    chat.projectId = project.id;
    store.saveChat(chat);
    chat.turns.forEach((turn, index) => store.saveTurn(chat.id, turn, index));
  }
  store.setCurrent(data.current);
  const current = data.records.find((chat) => chat.id === data.current);
  if (current) store.setCurrentProject(current.projectId);
  store.close();
}

const stubModel = { providerID: 'test', id: 'demo', name: 'Demo', variants: [], images: false };

function stubChat(path, directory) {
  return createChatHarness({ path, directory, models: [stubModel] }).chat;
}

test('SSE handles CRLF, comments and a Unicode character split across network reads', async () => {
  const bytes = Buffer.from(': comment\r\ndata: {"type":"connected",\r\ndata: "text":"café"}\r\n\r\n');
  const stream = ReadableStream.from([...bytes].map((byte) => Uint8Array.of(byte)));
  const events = [];
  await readEvents(stream, (event) => events.push(event));
  assert.deepEqual(events, [{ type: 'connected', text: 'café' }]);
});

test('catalog keeps provider identity and strips settings', () => {
  const data = ['one', 'two', 'ollama'].map((providerID) => ({
    id: 'same',
    name: 'Same',
    providerID,
    enabled: true,
    settings: { apiKey: 'secret' },
    variants: [{ id: 'high', settings: {} }],
    capabilities: { input: ['text', 'image'] },
  }));
  const result = modelCatalog(data, [{ id: 'two', name: 'Two' }], data[1]);
  assert.deepEqual(
    result.map((model) => [model.providerID, model.isDefault]),
    [
      ['two', true],
      ['one', false],
    ],
  );
  assert.equal(result[0].providerName, 'Two');
  assert.deepEqual(result[0].variants, ['high']);
  assert.equal(JSON.stringify(result).includes('secret'), false);
});

test('attachments support files alone and enforce image capability and UTF-8', () => {
  const text = { name: 'notes.txt', bytes: new TextEncoder().encode('hello') };
  assert.match(prepareAttachments([text], false).context, /hello/);
  const image = { name: 'image.png', bytes: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]) };
  assert.throws(() => prepareAttachments([image], false), /does not accept images/);
  const prepared = prepareAttachments([image], true);
  assert.match(prepared.files[0].uri, /^data:image\/png;base64,/);
  assert.equal(prepared.media.length, 1);
  assert.equal(prepared.media[0].name, 'image.png');
  assert.equal(prepared.media[0].mime, 'image/png');
  assert.match(prepared.media[0].id, /^[0-9a-f-]{36}$/i);
  assert.deepEqual([...prepared.media[0].bytes], [...image.bytes]);
  assert.throws(() => prepareAttachments([{ name: 'binary', bytes: Uint8Array.of(255) }], false), /UTF-8/);
});

test('turn and steer images keep metadata in snapshots and load preview bytes on demand', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-media-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const model = { ...stubModel, images: true, variants: [] };
  const first = createChatHarness({ path, directory: dir, models: [model] });
  const chat = first.chat;
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 9, 8, 7]);
  const jpeg = Buffer.from([255, 216, 255, 224, 1, 2, 3]);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'look', model, attachments: [{ name: 'shot.png', bytes: png }] });
  const turn = chat.snapshot().current.turns[0];
  assert.deepEqual(turn.attachments, ['shot.png']);
  assert.equal(turn.images.length, 1);
  assert.equal(turn.images[0].name, 'shot.png');
  assert.equal(turn.images[0].mime, 'image/png');
  assert.equal('bytes' in turn.images[0], false);
  assert.equal('uri' in turn.images[0], false);
  assert.doesNotMatch(JSON.stringify(chat.snapshot()), /data:image/);
  assert.deepEqual([...chat.media(turn.images[0].id).bytes], [...png]);
  assert.equal(chat.media(turn.images[0].id).mime, 'image/png');
  assert.throws(() => chat.media('not-a-media-id'), /Attachment is unavailable/);

  await chat.send({ text: 'check this too', model, mode: 'steer', attachments: [{ name: 'shot.jpg', bytes: jpeg }] });
  const steer = chat.snapshot().current.turns[0].items.find((item) => item.kind === 'steer');
  assert.equal(steer.images.length, 1);
  assert.equal(steer.images[0].name, 'shot.jpg');
  assert.equal(steer.images[0].mime, 'image/jpeg');
  assert.deepEqual([...chat.media(steer.images[0].id).bytes], [...jpeg]);
  assert.equal(first.calls.startTurn.length, 1);
  assert.match(first.calls.startTurn[0].message.files[0].uri, /^data:image\/png;base64,/);
  assert.equal(first.calls.steer.length, 1);
  assert.match(first.calls.steer[0].message.files[0].uri, /^data:image\/jpeg;base64,/);
  const firstImage = { ...turn.images[0] };
  const steerImage = { ...steer.images[0] };
  chat.close();

  const restored = createChatHarness({ path, directory: dir, models: [model] }).chat;
  t.after(() => restored.close());
  await restored.init();
  const restoredTurn = restored.snapshot().current.turns[0];
  assert.deepEqual(restoredTurn.images, [firstImage]);
  const restoredSteer = restoredTurn.items.find((item) => item.kind === 'steer');
  assert.deepEqual(restoredSteer.images, [steerImage]);
  assert.deepEqual([...restored.media(firstImage.id).bytes], [...png]);
  assert.deepEqual([...restored.media(steerImage.id).bytes], [...jpeg]);
});
test('turns route events, preserve receipts, and restore sessions from records', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const model = { providerID: 'test', id: 'demo', name: 'Demo', variants: ['high'], images: false };
  const first = createChatHarness({ path, directory: dir, models: [model] });
  const chat = first.chat;
  const event = (type, fields = {}, meta = {}) => first.emit(type, fields, meta);
  await chat.init();
  await chat.refresh();
  assert.equal(chat.snapshot().current.titleSource, 'initial');
  first.state.startTurnError = () => new Error('Provider rejected the prompt');
  await assert.rejects(chat.send({ text: 'keep this', model }), /rejected/);
  assert.equal(chat.snapshot().current.turns.length, 0);
  first.state.startTurnError = null;
  await chat.send({ text: 'hello', model, attachments: [] });
  assert.throws(() => chat.pick({ providerID: 'test', id: 'demo' }), /running turn/);
  event('text.delta', { textId: 'other:0', delta: 'wrong' }, { threadId: 'other' });
  event('reasoning.delta', { delta: 'private reasoning' });
  event('text.delta', { textId: 'a:0', delta: 'he' }, { id: 'repeat' });
  event('text.delta', { textId: 'a:0', delta: 'he' }, { id: 'repeat' });
  assert.equal(chat.snapshot().current.turns[0].items.find((item) => item.id === 'a:0').text, 'he');
  event('reasoning.delta', { reasoningId: 'reasoning:r:0', delta: 'thinking ' }, { id: 'rd0', created: 1000 });
  event('reasoning.delta', { reasoningId: 'reasoning:r:0', delta: 'hard' }, { id: 'rd1', created: 1100 });
  event('reasoning.completed', { reasoningId: 'reasoning:r:0', text: 'thinking hard' }, { id: 're', created: 2500 });
  const thought = chat.snapshot().current.turns[0].items[1];
  assert.equal(thought.kind, 'reasoning');
  assert.equal(thought.text, 'thinking hard');
  assert.equal(thought.status, 'completed');
  assert.equal(thought.created, 1000);
  assert.equal(thought.finished, 2500);
  event('tool.started', { toolId: 'tool:native:call_1', name: 'bash' });
  event('tool.input', { toolId: 'tool:native:call_1', input: { command: 'echo hi' } });
  event('tool.completed', { toolId: 'tool:native:call_1', content: [{ type: 'text', text: 'hi\n' }] });
  event('tool.started', { toolId: 'tool:native:call_2', name: 'edit' });
  event('tool.failed', { toolId: 'tool:native:call_2', error: { message: 'permission denied' } });
  const tools = chat.snapshot().current.turns[0].items.filter((item) => item.kind === 'tool');
  assert.equal(tools.length, 2);
  assert.equal(tools[0].id, 'tool:native:call_1');
  assert.deepEqual(tools[0].input, { command: 'echo hi' });
  assert.equal(tools[0].output, 'hi\n');
  assert.equal(tools[0].status, 'completed');
  assert.equal(tools[1].status, 'failed');
  assert.equal(tools[1].error, 'permission denied');
  event('permission.requested', { request: { id: 'p', name: 'shell', resources: ['echo hello'] } });
  await chat.reply({ id: 'p', decision: 'once' });
  assert.equal(first.calls.respond.at(-1).requestId, 'p');
  assert.equal(first.calls.respond.at(-1).decision, 'once');
  assert.equal(first.calls.respond.at(-1).nativeThreadId, 'native');
  event('permission.requested', {
    request: { id: 'p2', name: 'shell', resources: ['rm -rf build'], save: ['rm -rf *'] },
  });
  await chat.reply({ id: 'p2', decision: 'always' });
  assert.equal(first.calls.respond.at(-1).requestId, 'p2');
  assert.equal(first.calls.respond.at(-1).decision, 'always');
  event('permission.requested', { request: { id: 'p3', name: 'edit', resources: ['src/a.js'] } });
  await assert.rejects(chat.reply({ id: 'p3', decision: 'bogus' }), /approval decision/);
  event('question.requested', {
    request: {
      id: 'f',
      title: 'Question',
      questions: [
        {
          id: 'q',
          header: 'Q',
          question: 'Q',
          options: [],
          multiSelect: false,
          allowCustomAnswer: true,
          required: true,
        },
      ],
    },
  });
  await chat.reply({ id: 'f', answer: { q: 'yes' } });
  assert.equal(first.calls.respond.at(-1).requestId, 'f');
  assert.deepEqual(first.calls.respond.at(-1).answers, { q: 'yes' });
  event('text.completed', { textId: 'a:0', text: 'hello' });
  event('turn.completed', { status: 'completed' });
  const restoredHarness = createChatHarness({ path, directory: dir, models: [model] });
  const restored = restoredHarness.chat;
  await restored.init();
  assert.equal(restored.snapshot().current.session, 'native');
  assert.equal(restored.snapshot().current.turns[0].items[0].text, 'hello');
  assert.equal(restored.snapshot().current.turns[0].items[1].text, 'thinking hard');
  assert.equal(restored.snapshot().current.turns[0].status, 'completed');
  const check = new Store(path);
  assert.doesNotMatch(JSON.stringify(check.load()), /private reasoning|wrong/);
  check.close();
  await restored.refresh();
  await restored.setPermission('full-access');
  assert.equal(restored.snapshot().current.permission, 'full-access');
  await restored.setPermission('auto-accept-edits');
  assert.equal(restored.snapshot().current.permission, 'auto-accept-edits');
  await assert.rejects(restored.setPermission('bogus'), /Unknown permission level/);
  await restored.setPermission('full-access');
  assert.equal(restored.snapshot().error, undefined);
  assert.deepEqual(
    PERMISSION_LEVELS.filter((level) => level.isDefault).map((level) => level.id),
    ['full-access'],
  );
  restored.error = 'stale error';
  await restored.send({ text: 'again', model });
  assert.equal(restored.snapshot().error, undefined);
  assert.equal(restoredHarness.calls.startTurn.at(-1).nativeThreadId, 'native');
  assert.equal(restoredHarness.calls.startTurn.at(-1).permission, 'full-access');
  assert.equal(restoredHarness.calls.startTurn.at(-1).selection.variant, undefined);
  await restored.stop();
  assert.equal(restored.snapshot().current.turns.at(-1).status, 'stopped');
  chat.close();
  restored.close();
});
test('send recovers transparently when the stored session is gone', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const model = { providerID: 'test', id: 'demo', name: 'Demo', variants: [], images: false };
  const harness = createChatHarness({
    path,
    directory: dir,
    models: [model],
    nextNativeId: () => 'fresh-1',
    startTurnError: (input) =>
      input.nativeThreadId === 'old-session' ? providerError(PROVIDER_ERROR_CODES.NOT_FOUND, 'stale') : null,
  });
  const chat = harness.chat;
  seed(path, {
    records: [
      {
        id: 'chat-1',
        directory: dir,
        title: 'Old',
        updated: Date.now(),
        session: 'old-session',
        selection: model,
        turns: [],
      },
    ],
    current: 'chat-1',
  });
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'hi', model, attachments: [] });
  assert.equal(chat.snapshot().current.session, 'fresh-1');
  assert.equal(harness.calls.startTurn.length, 2);
  assert.equal(harness.calls.startTurn[0].nativeThreadId, 'old-session');
  assert.equal(harness.calls.openThread.length, 1);
  assert.equal(harness.calls.openThread[0].nativeThreadId, null);
  assert.equal(harness.calls.startTurn.at(-1).nativeThreadId, 'fresh-1');
  harness.emit('text.completed', { textId: 'a:0', text: 'recovered' });
  harness.emit('turn.completed', { status: 'completed' });
  assert.equal(chat.snapshot().current.turns.at(-1).status, 'completed');
  assert.equal(chat.snapshot().error, undefined);

  harness.state.startTurnError = () => providerError(PROVIDER_ERROR_CODES.NOT_FOUND, 'stale');
  harness.state.openThreadError = () => new Error('create failed');
  await assert.rejects(chat.send({ text: 'again', model, attachments: [] }), /create failed/);
  assert.equal(chat.snapshot().current.turns.length, 1);
  chat.close();
});
test('rename and remove manage chat records', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const model = { providerID: 'test', id: 'demo', name: 'Demo', variants: [], images: false };
  const harness = createChatHarness({ path, directory: dir, models: [model] });
  const chat = harness.chat;
  seed(path, {
    records: [
      { id: 'a', directory: dir, title: 'Alpha', updated: 1, turns: [], session: 's-a' },
      { id: 'b', directory: dir, title: 'Beta', updated: 2, turns: [], session: 's-b' },
    ],
    current: 'a',
  });
  await chat.init();
  await chat.refresh();

  chat.rename('a', '  Alpha   One  ');
  assert.equal(chat.snapshot().current.title, 'Alpha One');
  assert.equal(chat.records.find((record) => record.id === 'a').titleSource, 'manual');
  assert.throws(() => chat.rename('a', '   '), /80 characters/);
  assert.throws(() => chat.rename('missing', 'x'), /unavailable/);

  await chat.send({ text: 'hi', model, attachments: [] });
  assert.throws(() => chat.remove('a'), /running turn/);
  chat.remove('b');
  assert.deepEqual(
    chat.snapshot().history.map((entry) => entry.id),
    ['a'],
  );

  harness.emit('turn.completed', { status: 'completed' }, { id: 'e2' });
  chat.remove('a');
  assert.notEqual(chat.snapshot().current.id, 'a');
  assert.equal(chat.snapshot().history.length, 0);
  assert.throws(() => chat.remove('zzz'), /unavailable/);
  chat.close();
});
test('init imports legacy chats.json once and normalizes legacy permissions', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const model = { providerID: 'test', id: 'demo' };
  await writeFile(
    join(dir, 'chats.json'),
    JSON.stringify({
      current: 'legacy',
      records: [
        {
          id: 'legacy',
          directory: dir,
          title: 'Legacy chat',
          updated: 5,
          session: 'ses_legacy',
          selection: model,
          permission: 'ask',
          turns: [
            { id: 't1', text: 'old', attachments: [], status: 'completed', model: 'Demo', created: 1, items: [] },
          ],
        },
      ],
    }),
  );
  const chat = stubChat(path, dir);
  await chat.init();
  const state = chat.snapshot();
  assert.equal(state.storageError, undefined);
  assert.equal(state.current.id, 'legacy');
  assert.equal(state.current.session, 'ses_legacy');
  assert.equal(state.current.permission, 'supervised');
  assert.equal(state.current.turns.length, 1);
  chat.close();
  const reopened = stubChat(path, dir);
  await reopened.init();
  assert.equal(reopened.snapshot().current.id, 'legacy');
  reopened.close();
});

test('init preserves corrupt legacy JSON and marks storage read-only', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  await writeFile(join(dir, 'chats.json'), '{ broken');
  const chat = stubChat(path, dir);
  await chat.init();
  const state = chat.snapshot();
  assert.match(state.storageError, /could not be opened/);
  assert.deepEqual(state.history, []);
  assert.equal(await readFile(join(dir, 'chats.json'), 'utf8'), '{ broken');
  chat.close();
});

test('storage write failures set storageError and clear on the next success', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  seed(path, {
    current: 'a',
    records: [{ id: 'a', directory: dir, title: 'Alpha', updated: 1, turns: [] }],
  });
  const chat = stubChat(path, dir);
  await chat.init();
  const original = chat.store.saveChat.bind(chat.store);
  chat.store.saveChat = () => {
    throw new Error('disk full');
  };
  chat.rename('a', 'Renamed');
  assert.equal(chat.snapshot().storageError, 'Could not save chat history to disk.');
  chat.store.saveChat = original;
  chat.rename('a', 'Renamed again');
  assert.equal(chat.snapshot().storageError, undefined);
  chat.close();
});

test('persists completed items mid-turn and restores them interrupted after an abrupt close', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const model = { providerID: 'test', id: 'demo', name: 'Demo', variants: [], images: false };
  const harness = createChatHarness({ path, directory: dir, models: [model] });
  const chat = harness.chat;
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'work', model });
  harness.emit('text.completed', { textId: 'a:0', text: 'partial answer' });
  harness.emit('tool.started', { toolId: 'tool:native:c1', name: 'bash' });
  harness.emit('tool.input', { toolId: 'tool:native:c1', input: { command: 'ls' } });
  harness.emit('tool.completed', { toolId: 'tool:native:c1', content: [{ type: 'text', text: 'file.js\n' }] });
  harness.emit('permission.requested', { request: { id: 'p1', name: 'shell', resources: ['ls'], save: [] } });
  chat.close();

  const restored = stubChat(path, dir);
  await restored.init();
  const turn = restored.snapshot().current.turns[0];
  assert.equal(turn.status, 'interrupted');
  assert.equal(turn.error, 'GolemCode closed before this turn finished.');
  assert.equal(restored.snapshot().resuming, true);
  assert.deepEqual(
    turn.items.map((item) => item.id),
    ['a:0', 'tool:native:c1', 'p1'],
  );
  assert.equal(turn.items[0].text, 'partial answer');
  assert.equal(turn.items[1].output, 'file.js\n');
  assert.equal(turn.items[2].status, 'stopped');
  restored.close();
});
test('streaming text deltas are not persisted before they end', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const model = { providerID: 'test', id: 'demo', name: 'Demo', variants: [], images: false };
  const harness = createChatHarness({ path, directory: dir, models: [model] });
  const chat = harness.chat;
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'work', model });
  harness.emit('text.delta', { textId: 'b:0', delta: 'typing' }, { id: 'e2' });
  chat.close();
  const restored = stubChat(path, dir);
  await restored.init();
  const turn = restored.snapshot().current.turns[0];
  assert.equal(turn.status, 'interrupted');
  assert.equal(restored.snapshot().resuming, true);
  assert.equal(turn.items.length, 0);
  restored.close();
});
test('close is idempotent', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const chat = stubChat(join(dir, 'chats.db'), dir);
  await chat.init();
  chat.close();
  assert.doesNotThrow(() => chat.close());
});

test('init preserves a corrupt database and marks storage read-only', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  await writeFile(path, 'not a database');
  const chat = stubChat(path, dir);
  await chat.init();
  const state = chat.snapshot();
  assert.match(state.storageError, /could not be opened/);
  assert.deepEqual(state.history, []);
  assert.equal(await readFile(path, 'utf8'), 'not a database');
  chat.close();
});

test('stop finishes locally when the server cannot be interrupted', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const model = { providerID: 'test', id: 'demo', name: 'Demo', variants: [], images: false };
  const harness = createChatHarness({
    path: join(dir, 'chats.db'),
    directory: dir,
    models: [model],
    stopError: new Error('The provider returned HTTP 500.'),
  });
  const chat = harness.chat;
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'hi', model, attachments: [] });
  await chat.stop();
  assert.equal(harness.calls.stop.length, 1);
  assert.equal(harness.calls.stop[0].nativeThreadId, 'native');
  assert.equal(chat.snapshot().busy, false);
  assert.equal(chat.snapshot().current.turns[0].status, 'stopped');
  chat.close();
});
test('stopping while prompt dispatch is pending stops once accepted', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const model = { providerID: 'test', id: 'demo', name: 'Demo', variants: [], images: false };
  let releasePrompt;
  const gate = new Promise((resolve) => {
    releasePrompt = resolve;
  });
  const harness = createChatHarness({
    path: join(dir, 'chats.db'),
    directory: dir,
    models: [model],
    startTurnGate: gate,
  });
  const chat = harness.chat;
  await chat.init();
  await chat.refresh();
  const sending = chat.send({ text: 'hi', model, attachments: [] });
  while (harness.calls.startTurn.length === 0) await Promise.resolve();
  await chat.stop();
  await chat.stop();
  releasePrompt();
  await sending;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(harness.calls.stop.length, 1);
  assert.equal(chat.snapshot().busy, false);
  assert.equal(chat.snapshot().current.turns[0].status, 'stopped');
  chat.close();
});
test('chosen folder project persists across restarts', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const chosen = join(dir, 'chosen');
  const other = join(dir, 'other');
  await mkdir(chosen);
  await mkdir(other);
  const first = stubChat(path, dir);
  await first.init();
  assert.equal(first.snapshot().current.directory, resolve(dir));
  first.open(null, chosen);
  const chosenProjectId = first.snapshot().currentProjectId;
  first.close();
  const store = new Store(path);
  assert.equal(store.load().defaultDirectory, null);
  assert.equal(
    store.load().projects.some((project) => project.workspaceRoot === chosen),
    true,
  );
  assert.equal(store.load().currentProjectId, chosenProjectId);
  store.close();
  const second = stubChat(path, other);
  await second.init();
  assert.equal(second.snapshot().current.directory, chosen);
  assert.equal(second.snapshot().currentProjectId, chosenProjectId);
  second.close();
});

test('opening an existing chat keeps its project context without dropping other projects', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const work = join(dir, 'work');
  const persisted = join(dir, 'persisted');
  await mkdir(work);
  await mkdir(persisted);
  seed(path, {
    current: 'a',
    records: [{ id: 'a', directory: work, title: 'Alpha', updated: 1, turns: [] }],
  });
  const store = new Store(path);
  const savedProject = {
    id: crypto.randomUUID(),
    title: 'Persisted',
    workspaceRoot: persisted,
    created: 1,
    updated: 1,
  };
  store.saveProject(savedProject);
  store.close();
  const chat = stubChat(path, dir);
  await chat.init();
  assert.equal(chat.snapshot().current.directory, work);
  chat.open('a');
  const check = new Store(path);
  assert.equal(
    check.load().projects.some((project) => project.id === savedProject.id),
    true,
  );
  check.close();
  chat.open(null);
  assert.equal(chat.snapshot().current.directory, work);
  const updated = new Store(path);
  assert.equal(updated.load().currentProjectId, updated.load().projects.find((p) => p.workspaceRoot === work).id);
  updated.close();
  chat.close();
});

test('corrupt chat database can be recovered while preserving the original file', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  await writeFile(path, 'not a database');
  const chat = stubChat(path, dir);
  await chat.init();
  assert.match(chat.snapshot().storageError, /could not be opened/);
  assert.equal(chat.snapshot().storageRecoverable, true);
  await chat.recoverStorage();
  assert.equal(chat.snapshot().storageError, undefined);
  assert.equal(chat.snapshot().storageRecoverable, false);
  assert.deepEqual(chat.snapshot().history, []);
  const backups = (await readdir(dir)).filter((name) => name.startsWith('chats.db.corrupt-'));
  assert.equal(backups.length, 1);
  assert.equal(await readFile(join(dir, backups[0]), 'utf8'), 'not a database');
  chat.close();
});

test('corrupt legacy JSON can be recovered while preserving the original file', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const legacy = join(dir, 'chats.json');
  await writeFile(legacy, '{ not json');
  const chat = stubChat(join(dir, 'chats.db'), dir);
  await chat.init();
  assert.equal(chat.snapshot().storageRecoverable, true);
  await chat.recoverStorage();
  assert.equal(chat.snapshot().storageError, undefined);
  assert.equal(chat.snapshot().storageRecoverable, false);
  const backups = (await readdir(dir)).filter((name) => name.startsWith('chats.json.corrupt-'));
  assert.equal(backups.length, 1);
  assert.equal(await readFile(join(dir, backups[0]), 'utf8'), '{ not json');
  chat.close();
});

test('recovery keeps records read-only when the unreadable file cannot be moved', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  await writeFile(path, 'not a database');
  const chat = stubChat(path, dir);
  await chat.init();
  await rm(dir, { recursive: true, force: true });
  await assert.rejects(chat.recoverStorage(), /could not move/i);
  assert.equal(chat.snapshot().storageRecoverable, true);
  assert.match(chat.snapshot().storageError, /could not move/i);
});

test('snapshot returns a live state view without deep cloning', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const chat = stubChat(join(dir, 'chats.db'), dir);
  await chat.init();
  const snapshot = chat.snapshot();
  assert.equal(snapshot.current, chat.current);
  assert.equal(snapshot.models, chat.models);
  chat.close();
});

test('replayed tool start events do not duplicate or reset tool rows', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const model = { providerID: 'test', id: 'demo', name: 'Demo', variants: [], images: false };
  const harness = createChatHarness({ path: join(dir, 'chats.db'), directory: dir, models: [model] });
  const chat = harness.chat;
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'hi', model, attachments: [] });
  const event = (type, fields, id) => harness.emit(type, fields, { id });
  const tools = () => chat.snapshot().current.turns[0].items.filter((item) => item.kind === 'tool');
  event('tool.started', { toolId: 'tool:native:call_1', name: 'bash' }, 'e1');
  event('tool.started', { toolId: 'tool:native:call_1', name: 'bash' }, 'e2');
  assert.equal(tools().length, 1);
  event('tool.input', { toolId: 'tool:native:call_1', input: { command: 'echo hi' } }, 'e3');
  event('tool.completed', { toolId: 'tool:native:call_1', content: [{ type: 'text', text: 'hi' }] }, 'e4');
  event('tool.started', { toolId: 'tool:native:call_1', name: 'bash' }, 'e5');
  assert.equal(tools().length, 1);
  assert.equal(tools()[0].status, 'completed');
  assert.equal(tools()[0].output, 'hi');
  chat.close();
});
test('deleting the last chat keeps the current project workspace', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const work = join(dir, 'work');
  await mkdir(work);
  seed(path, {
    current: 'a',
    records: [{ id: 'a', directory: work, title: 'Alpha', updated: 1, turns: [] }],
  });
  const chat = stubChat(path, dir);
  await chat.init();
  assert.equal(chat.snapshot().current.directory, work);
  const projectId = chat.snapshot().currentProjectId;
  chat.remove('a');
  assert.equal(chat.snapshot().history.length, 0);
  assert.equal(chat.snapshot().current.directory, work);
  assert.equal(chat.snapshot().currentProjectId, projectId);
  const check = new Store(path);
  assert.equal(
    check.load().projects.some((project) => project.id === projectId),
    true,
  );
  assert.equal(check.load().currentProjectId, projectId);
  check.close();
  chat.close();
});

test('recovery rolls back completed renames when a later artifact cannot be moved', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const wal = path + '-wal';
  await writeFile(path, 'not a database');
  const chat = stubChat(path, dir);
  await chat.init();
  await writeFile(wal, 'wal bytes');
  const conflict = wal + '.corrupt-777';
  await mkdir(conflict);
  await writeFile(join(conflict, 'keep'), 'x');
  const realNow = Date.now;
  Date.now = () => 777;
  try {
    await assert.rejects(chat.recoverStorage(), /could not move/i);
    assert.equal(chat.snapshot().storageRecoverable, true);
    assert.match(chat.snapshot().storageError, /could not move/i);
    assert.equal(await readFile(path, 'utf8'), 'not a database');
    assert.equal(await readFile(wal, 'utf8'), 'wal bytes');
    assert.deepEqual(
      (await readdir(dir)).filter((name) => name === 'chats.db.corrupt-777'),
      [],
    );
    await rm(conflict, { recursive: true });
    await chat.recoverStorage();
    assert.equal(chat.snapshot().storageRecoverable, false);
    assert.equal(chat.snapshot().storageError, undefined);
    assert.equal(await readFile(path + '.corrupt-777', 'utf8'), 'not a database');
    assert.equal(await readFile(wal + '.corrupt-777', 'utf8'), 'wal bytes');
    chat.close();
  } finally {
    Date.now = realNow;
  }
});

test('legacy JSON recovery preserves persisted projects', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const persisted = join(dir, 'persisted');
  await mkdir(persisted);
  const store = new Store(path);
  const project = {
    id: crypto.randomUUID(),
    title: 'Persisted',
    workspaceRoot: persisted,
    created: 1,
    updated: 1,
  };
  store.saveProject(project);
  store.setCurrentProject(project.id);
  store.close();
  await writeFile(join(dir, 'chats.json'), '{ not json');
  const chat = stubChat(path, dir);
  await chat.init();
  assert.equal(chat.snapshot().storageRecoverable, true);
  await chat.recoverStorage();
  assert.equal(chat.snapshot().storageError, undefined);
  assert.equal(chat.snapshot().current.directory, persisted);
  assert.equal(chat.snapshot().currentProjectId, project.id);
  const check = new Store(path);
  assert.equal(
    check.load().projects.some((entry) => entry.id === project.id),
    true,
  );
  check.close();
  chat.close();
});

test('manual compaction on the same session settles early events without writing a turn', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-compact-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const model = { ...stubModel, variants: [] };
  const path = join(dir, 'chats.db');
  const record = {
    id: 'existing',
    title: 'Existing',
    updated: Date.now(),
    directory: dir,
    session: 'native',
    turns: [],
  };
  seed(path, { current: record.id, records: [record] });
  const harness = createChatHarness({ path, directory: dir, models: [model] });
  const chat = harness.chat;
  harness.state.compactHandler = async (input) => {
    harness.emit('compaction.started', { reason: 'manual', inputId: input.inputId });
    harness.emit('compaction.completed', { reason: 'manual' }, { threadId: 'foreign' });
    assert.equal(chat.snapshot().compaction.status, 'running');
    harness.emit('compaction.completed', { reason: 'manual', inputId: input.inputId });
    assert.equal(chat.snapshot().busy, true);
  };
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await chat.compact(model);
  assert.equal(harness.calls.compact.length, 1);
  assert.equal(harness.calls.compact[0].nativeThreadId, 'native');
  assert.equal(harness.calls.startTurn.length, 0);
  assert.equal(chat.snapshot().busy, false);
  assert.equal(chat.snapshot().compaction.status, 'completed');
  assert.deepEqual(chat.snapshot().current.turns, []);
  assert.equal(chat.snapshot().current.session, 'native');
  assert.doesNotMatch(JSON.stringify(chat.snapshot()), /Native summary/);

  harness.state.compactHandler = async () => {};
  await chat.compact(model);
  await chat.stop();
  assert.equal(harness.calls.stop.length, 1);
  assert.equal(harness.calls.stop[0].nativeThreadId, 'native');
  assert.equal(chat.snapshot().compaction.status, 'stopped');

  await chat.compact(model);
  harness.lose();
  assert.equal(chat.snapshot().compaction.status, 'failed');
  assert.equal(chat.snapshot().busy, false);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  await chat.compact(model);
  t.mock.timers.tick(120_000);
  assert.equal(chat.snapshot().busy, false);
  assert.match(chat.snapshot().compaction.message, /did not confirm/);
  t.mock.timers.reset();

  harness.state.compactError = providerError(PROVIDER_ERROR_CODES.NOT_FOUND, 'Missing');
  await assert.rejects(chat.compact(model), /could not find this session/);
  assert.equal(chat.snapshot().current.session, 'native');
  chat.close();
});

test('manual compaction rejects a selection from another provider instance before sending a turn', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-compact-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const record = {
    id: 'existing',
    title: 'Existing',
    updated: Date.now(),
    directory: dir,
    session: 'native',
    turns: [],
  };
  seed(path, { current: record.id, records: [record] });
  const opencode = createProviderHarness({
    instanceId: 'opencode',
    driver: 'opencode',
    models: [{ ...stubModel }],
  });
  const other = createProviderHarness({
    instanceId: 'other',
    driver: 'other',
    models: [{ id: 'other-demo', providerID: 'other', name: 'Other', variants: [], images: false }],
  });
  const registry = new ProviderRegistry([opencode.provider, other.provider]);
  const chat = new Chat(registry, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  const otherModel = chat.snapshot().models.find((model) => model.id === 'other-demo');
  assert.ok(otherModel);
  assert.equal(otherModel.instanceId, 'other');

  await assert.rejects(chat.compact(otherModel), /send a message with this model first/i);
  assert.equal(opencode.calls.compact.length, 0);
  assert.equal(other.calls.compact.length, 0);
  assert.equal(opencode.calls.openThread.length, 0);
  assert.equal(other.calls.openThread.length, 0);
  assert.equal(opencode.calls.startTurn.length, 0);
  assert.equal(other.calls.startTurn.length, 0);
  assert.equal(chat.snapshot().compaction, undefined);
  assert.equal(chat.snapshot().busy, false);
  assert.equal(chat.snapshot().current.session, 'native');
});

test('auto compaction activity stays outside the transcript and clear preserves the old chat', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-compact-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const model = { ...stubModel, variants: [] };
  const harness = createChatHarness({
    path: join(dir, 'chats.db'),
    directory: dir,
    models: [model],
    nextNativeId: (_input, count) => 'session-' + count,
  });
  const chat = harness.chat;
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'first', model });
  const original = chat.snapshot().current;
  harness.emit('compaction.started', { reason: 'auto' });
  assert.equal(chat.snapshot().compaction.status, 'running');
  harness.emit('compaction.completed', { reason: 'auto' });
  assert.equal(chat.snapshot().compaction.status, 'completed');
  assert.equal(original.turns[0].items.length, 1);
  assert.equal(original.turns[0].items[0].kind, 'compaction');
  assert.equal(original.turns[0].items[0].source, 'automatic');
  assert.equal(original.turns[0].items[0].status, 'completed');
  assert.doesNotMatch(JSON.stringify(original.turns[0].items), /Summary/);
  harness.emit('turn.completed', { status: 'completed' });
  chat.open(null);
  assert.equal(chat.snapshot().compaction, undefined);
  assert.ok(chat.snapshot().history.some((record) => record.id === original.id));
  await chat.send({ text: 'fresh', model });
  assert.notEqual(chat.snapshot().current.session, original.session);
  await chat.stop();
  chat.open(original.id);
  assert.equal(chat.snapshot().current.session, 'session-1');
  assert.equal(chat.snapshot().current.turns[0].text, 'first');
  assert.equal(chat.snapshot().current.turns[0].items[0].kind, 'compaction');
  chat.close();
});
test('completed manual compaction adds a persisted transcript marker', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-compact-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const model = { ...stubModel, variants: [] };
  const path = join(dir, 'chats.db');
  seed(path, {
    current: 'existing',
    records: [
      {
        id: 'existing',
        title: 'Existing',
        updated: Date.now(),
        directory: dir,
        session: 'native',
        turns: [
          {
            id: 't1',
            text: 'hello',
            attachments: [],
            status: 'completed',
            model: 'Fixture model',
            created: 1,
            items: [{ id: 'a:0', kind: 'text', text: 'earlier reply' }],
          },
        ],
      },
    ],
  });
  const harness = createChatHarness({ path, directory: dir, models: [model] });
  const chat = harness.chat;
  harness.state.compactHandler = async (input) => {
    harness.emit('compaction.started', { reason: 'manual', inputId: input.inputId });
    harness.emit('compaction.completed', { reason: 'manual', inputId: input.inputId });
  };
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await chat.compact(model);
  const turn = chat.snapshot().current.turns[0];
  assert.equal(turn.items.length, 2);
  assert.equal(turn.items[0].text, 'earlier reply');
  assert.equal(turn.items[1].kind, 'compaction');
  assert.equal(turn.items[1].source, 'manual');
  assert.equal(turn.items[1].status, 'completed');
  assert.doesNotMatch(JSON.stringify(turn.items), /Summary/);
  chat.close();

  const restored = stubChat(path, dir);
  t.after(() => restored.close());
  await restored.init();
  const restoredTurn = restored.snapshot().current.turns[0];
  assert.equal(restoredTurn.items.length, 2);
  assert.equal(restoredTurn.items[1].kind, 'compaction');
  assert.equal(restoredTurn.items[1].source, 'manual');
  assert.equal(restoredTurn.items[1].status, 'completed');
});
test('follow-up behavior defaults to steer and persists', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-steer-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  let chat = stubChat(path, dir);
  await chat.init();
  assert.equal(chat.snapshot().followUpBehavior, 'steer');
  assert.equal(chat.snapshot().canSteer, false);
  assert.deepEqual(chat.snapshot().current.queue, []);
  assert.equal(chat.snapshot().current.queueHeld, false);
  chat.setFollowUpBehavior('queue');
  assert.equal(chat.snapshot().followUpBehavior, 'queue');
  assert.throws(() => chat.setFollowUpBehavior('bogus'), /follow-up/i);
  chat.close();
  chat = stubChat(path, dir);
  await chat.init();
  assert.equal(chat.snapshot().followUpBehavior, 'queue');
  chat.close();
});

test('steering an active turn adds a pending steer item and marks delivery', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-steer-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { chat, calls, emit } = createChatHarness({ path, directory: dir, models: [stubModel] });
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  assert.equal(chat.snapshot().canSteer, true);
  const result = await chat.send({ text: 'focus on tests', model: stubModel, mode: 'steer' });
  assert.equal(result.steered, true);
  assert.equal(calls.steer.length, 1);
  const { nativeThreadId: session, steerId: inboxID, message: body } = calls.steer[0];
  assert.equal(session, 'native');
  assert.match(inboxID, /^msg_golem_steer_/);
  assert.equal(body.text, withRuntimeInstructions('focus on tests'));
  const item = chat.snapshot().current.turns[0].items.find((entry) => entry.kind === 'steer');
  assert.equal(item.id, 'steer:' + inboxID);
  assert.equal(item.status, 'pending');
  assert.equal(item.text, 'focus on tests');
  emit('steer.delivered', { steerId: inboxID });
  assert.equal(chat.snapshot().current.turns[0].items.find((entry) => entry.kind === 'steer').status, 'delivered');
  chat.close();
  const restored = stubChat(path, dir);
  await restored.init();
  const restoredItem = restored.snapshot().current.turns[0].items.find((entry) => entry.kind === 'steer');
  assert.equal(restoredItem.status, 'delivered');
  restored.close();
});

test('cancelled and pending steers reload as cancelled', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-steer-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { chat, calls, emit } = createChatHarness({ path, directory: dir, models: [stubModel] });
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  await chat.send({ text: 'first steer', model: stubModel, mode: 'steer' });
  const firstInbox = calls.steer[0].steerId;
  emit('steer.cancelled', { steerId: firstInbox });
  assert.equal(chat.snapshot().current.turns[0].items.find((entry) => entry.kind === 'steer').status, 'cancelled');
  await chat.send({ text: 'second steer', model: stubModel, mode: 'steer' });
  chat.close();
  const restored = stubChat(path, dir);
  await restored.init();
  const steers = restored.snapshot().current.turns[0].items.filter((entry) => entry.kind === 'steer');
  assert.deepEqual(
    steers.map((entry) => entry.status),
    ['cancelled', 'cancelled'],
  );
  restored.close();
});

test('steer completion race queues the message once', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-steer-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const harness = createChatHarness({ path, directory: dir, models: [stubModel] });
  const { chat, calls, emit } = harness;
  harness.state.steerError = () => {
    emit('turn.completed', { status: 'completed' });
    return providerError(PROVIDER_ERROR_CODES.REQUEST_GONE, 'turn already completed');
  };
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  const result = await chat.send({ text: 'change plan', model: stubModel, mode: 'steer' });
  assert.equal(result.queued, true);
  assert.equal(chat.snapshot().current.turns[0].status, 'completed');
  assert.equal(
    chat.snapshot().current.turns[0].items.some((entry) => entry.kind === 'steer'),
    false,
  );
  await settleUntil(() => calls.startTurn.length === 2);
  assert.equal(calls.startTurn.length, 2);
  assert.match(calls.startTurn[1].message.text, /change plan/);
  assert.equal(chat.snapshot().current.queue.length, 0);
  assert.equal(chat.snapshot().current.turns.length, 2);
  await chat.stop();
  chat.close();
  const restored = stubChat(path, dir);
  await restored.init();
  assert.equal(
    restored.snapshot().current.turns[0].items.some((entry) => entry.kind === 'steer'),
    false,
  );
  assert.equal(restored.snapshot().current.turns.length, 2);
  assert.equal(restored.snapshot().current.turns[1].text, 'change plan');
  restored.close();
});
test('mode steer during compaction queues instead of steering', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-steer-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const model = { ...stubModel, variants: [] };
  const path = join(dir, 'chats.db');
  seed(path, {
    current: 'existing',
    records: [{ id: 'existing', directory: dir, title: 'Existing', updated: 1, session: 'native', turns: [] }],
  });
  const harness = createChatHarness({
    path,
    directory: dir,
    models: [model],
    compactHandler: async () => {},
  });
  const chat = harness.chat;
  await chat.init();
  await chat.refresh();
  const compaction = chat.compact(model);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(chat.snapshot().compaction.status, 'running');
  assert.equal(chat.snapshot().canSteer, false);
  const result = await chat.send({ text: 'after compact', model, mode: 'steer' });
  assert.equal(result.queued, true);
  assert.equal(harness.calls.steer.length, 0);
  assert.equal(chat.snapshot().current.queue[0].text, 'after compact');
  await chat.stop();
  await compaction;
  chat.close();
});
test('stop cancels pending steers and calls cancelInbox', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-steer-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { chat, calls } = createChatHarness({ path, directory: dir, models: [stubModel] });
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  await chat.send({ text: 'steer me', model: stubModel, mode: 'steer' });
  const inboxID = calls.steer[0].steerId;
  await chat.stop();
  assert.equal(calls.stop.length, 1);
  assert.equal(calls.stop[0].nativeThreadId, 'native');
  assert.equal(calls.cancelSteer.length, 1);
  assert.equal(calls.cancelSteer[0].nativeThreadId, 'native');
  assert.equal(calls.cancelSteer[0].steerId, inboxID);
  const turn = chat.snapshot().current.turns[0];
  assert.equal(turn.status, 'stopped');
  assert.equal(turn.items.find((entry) => entry.kind === 'steer').status, 'cancelled');
  chat.close();
});

async function settleUntil(predicate) {
  for (let i = 0; i < 100 && !predicate(); i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

test('sending while a turn runs queues with attachments and drains after finish', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-queue-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { chat, calls, emit } = createChatHarness({ path, directory: dir, models: [stubModel] });
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  const result = await chat.send({
    text: 'queued follow-up',
    attachments: [{ name: 'note.txt', bytes: new TextEncoder().encode('context') }],
    model: stubModel,
    mode: 'queue',
  });
  assert.equal(result.queued, true);
  assert.equal(calls.startTurn.length, 1);
  const queue = chat.snapshot().current.queue;
  assert.equal(queue.length, 1);
  assert.equal(queue[0].text, 'queued follow-up');
  assert.equal(queue[0].attachments[0].name, 'note.txt');
  assert.deepEqual(queue[0].selection, { instanceId: 'opencode', providerID: 'test', id: 'demo' });
  emit('turn.completed', { status: 'completed' });
  await settleUntil(() => calls.startTurn.length === 2);
  assert.equal(calls.startTurn.length, 2);
  assert.equal(calls.startTurn[1].nativeThreadId, 'native');
  assert.match(calls.startTurn[1].message.text, /queued follow-up/);
  assert.match(calls.startTurn[1].message.text, /note\.txt/);
  assert.equal(chat.snapshot().current.queue.length, 0);
  assert.equal(chat.snapshot().current.turns.length, 2);
  await chat.stop();
});

test('queue persists across reload and drains after refresh when not held', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-queue-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  seed(path, {
    current: 'c',
    records: [{ id: 'c', directory: dir, title: 'C', updated: 1, session: 'native', selection: stubModel, turns: [] }],
  });
  const store = new Store(path);
  store.saveQueue({
    id: 'c',
    queue: [
      {
        id: 'q1',
        text: 'later',
        attachments: [],
        selection: stubModel,
        created: 1,
      },
    ],
  });
  store.close();
  const { chat, calls } = createChatHarness({ path, directory: dir, models: [stubModel] });
  t.after(() => chat.close());
  await chat.init();
  assert.equal(chat.snapshot().current.queue.length, 1);
  await chat.refresh();
  await settleUntil(() => calls.startTurn.length === 1);
  assert.equal(calls.startTurn.length, 1);
  assert.equal(calls.startTurn[0].nativeThreadId, 'native');
  assert.match(calls.startTurn[0].message.text, /later/);
  assert.equal(chat.snapshot().current.queue.length, 0);
  await chat.stop();
});

test('held queue survives reload and waits for sendQueuedNow', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-queue-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  seed(path, {
    current: 'c',
    records: [
      {
        id: 'c',
        directory: dir,
        title: 'C',
        updated: 1,
        session: 'native',
        selection: stubModel,
        turns: [],
        queueHeld: true,
      },
    ],
  });
  const store = new Store(path);
  store.saveQueue({
    id: 'c',
    queue: [{ id: 'q1', text: 'held follow-up', attachments: [], selection: stubModel, created: 1 }],
  });
  store.close();
  const { chat, calls } = createChatHarness({ path, directory: dir, models: [stubModel] });
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(calls.startTurn.length, 0);
  assert.equal(chat.snapshot().current.queueHeld, true);
  await chat.sendQueuedNow('q1');
  assert.equal(calls.startTurn.length, 1);
  assert.match(calls.startTurn[0].message.text, /held follow-up/);
  assert.equal(chat.snapshot().current.queueHeld, false);
  await chat.stop();
});

test('queue edit, remove, and reorder validate and persist', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-queue-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { chat, calls } = createChatHarness({ path, directory: dir, models: [stubModel] });
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  const one = await chat.send({ text: 'one', model: stubModel, mode: 'queue' });
  const two = await chat.send({ text: 'two', model: stubModel, mode: 'queue' });
  const three = await chat.send({ text: 'three', model: stubModel, mode: 'queue' });
  chat.editQueued(one.id, { text: ' edited one ', attachments: [] });
  assert.equal(chat.snapshot().current.queue[0].text, 'edited one');
  assert.throws(() => chat.editQueued(one.id, { text: '   ', attachments: [] }), /Enter a message/);
  assert.throws(
    () =>
      chat.editQueued(one.id, {
        text: 'pic',
        attachments: [{ name: 'pic.png', bytes: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]) }],
      }),
    /does not accept images/,
  );
  chat.reorderQueued(three.id, one.id);
  assert.deepEqual(
    chat.snapshot().current.queue.map((entry) => entry.id),
    [three.id, one.id, two.id],
  );
  chat.reorderQueued(three.id, null);
  assert.deepEqual(
    chat.snapshot().current.queue.map((entry) => entry.id),
    [one.id, two.id, three.id],
  );
  chat.removeQueued(two.id);
  assert.deepEqual(
    chat.snapshot().current.queue.map((entry) => entry.id),
    [one.id, three.id],
  );
  assert.throws(() => chat.removeQueued('missing'), /unavailable/);
  assert.throws(() => chat.editQueued('missing', { text: 'x', attachments: [] }), /unavailable/);
  assert.throws(() => chat.reorderQueued('missing', null), /unavailable/);
  assert.equal(calls.startTurn.length, 1);
  const check = new Store(path);
  assert.deepEqual(
    check.load().records[0].queue.map((entry) => entry.id),
    [one.id, three.id],
  );
  check.close();
});

test('sendQueuedNow promotes a queued message to steer on an active turn', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-queue-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { chat, calls } = createChatHarness({ path, directory: dir, models: [stubModel] });
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  const queued = await chat.send({ text: 'now steer', model: stubModel, mode: 'queue' });
  const result = await chat.sendQueuedNow(queued.id);
  assert.equal(result.steered, true);
  assert.equal(calls.steer.length, 1);
  assert.equal(calls.steer[0].message.text, withRuntimeInstructions('now steer'));
  assert.equal(chat.snapshot().current.queue.length, 0);
  const steer = chat.snapshot().current.turns[0].items.find((entry) => entry.kind === 'steer');
  assert.equal(steer.promoted, true);
  assert.equal(steer.status, 'pending');
  await chat.stop();
});

test('stop holds the queue until resumed', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-queue-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const first = createChatHarness({ path, directory: dir, models: [stubModel] });
  let chat = first.chat;
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  const queued = await chat.send({ text: 'after stop', model: stubModel, mode: 'queue' });
  await chat.stop();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(first.calls.startTurn.length, 1);
  assert.equal(chat.snapshot().current.queueHeld, true);
  const check = new Store(path);
  const saved = check.load().records[0];
  assert.equal(saved.queueHeld, true);
  assert.equal(saved.queue[0].id, queued.id);
  check.close();
  chat.close();

  const second = createChatHarness({ path, directory: dir, models: [stubModel] });
  chat = second.chat;
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(second.calls.startTurn.length, 0);
  await chat.sendQueuedNow(queued.id);
  assert.equal(second.calls.startTurn.length, 1);
  assert.match(second.calls.startTurn[0].message.text, /after stop/);
  assert.equal(chat.snapshot().current.queueHeld, false);
  await chat.stop();
});

test('direct idle send clears held queue and drains after it finishes', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-queue-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  seed(path, {
    current: 'c',
    records: [
      {
        id: 'c',
        directory: dir,
        title: 'C',
        updated: 1,
        session: 'native',
        selection: stubModel,
        turns: [],
        queueHeld: true,
      },
    ],
  });
  const store = new Store(path);
  store.saveQueue({
    id: 'c',
    queue: [{ id: 'q1', text: 'queued after direct', attachments: [], selection: stubModel, created: 1 }],
  });
  store.close();
  const { chat, calls, emit } = createChatHarness({ path, directory: dir, models: [stubModel] });
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(calls.startTurn.length, 0);
  await chat.send({ text: 'direct message', model: stubModel });
  assert.equal(calls.startTurn.length, 1);
  assert.match(calls.startTurn[0].message.text, /direct message/);
  assert.equal(chat.snapshot().current.queueHeld, false);
  emit('turn.completed', { status: 'completed' });
  await settleUntil(() => calls.startTurn.length === 2);
  assert.equal(calls.startTurn.length, 2);
  assert.match(calls.startTurn[1].message.text, /queued after direct/);
  await chat.stop();
});

test('queue drain failure restores head and holds queue', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-queue-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  seed(path, {
    current: 'c',
    records: [{ id: 'c', directory: dir, title: 'C', updated: 1, session: 'native', selection: stubModel, turns: [] }],
  });
  const store = new Store(path);
  store.saveQueue({
    id: 'c',
    queue: [
      {
        id: 'q1',
        text: 'broken model',
        attachments: [],
        selection: { providerID: 'test', id: 'gone' },
        created: 1,
      },
    ],
  });
  store.close();
  const { chat, calls } = createChatHarness({ path, directory: dir, models: [stubModel] });
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await settleUntil(() => chat.snapshot().current.queueHeld === true);
  assert.equal(calls.startTurn.length, 0);
  assert.equal(chat.snapshot().current.queueHeld, true);
  assert.equal(chat.snapshot().current.queue[0].id, 'q1');
  assert.match(chat.snapshot().error, /available model/);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(calls.startTurn.length, 0);
  const check = new Store(path);
  assert.equal(check.load().records[0].queueHeld, true);
  assert.equal(check.load().records[0].queue[0].id, 'q1');
  check.close();
});

test('compaction terminal drains queued messages and blocks sendQueuedNow while running', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-compact-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  seed(path, {
    current: 'existing',
    records: [
      {
        id: 'existing',
        directory: dir,
        title: 'Existing',
        updated: 1,
        session: 'native',
        selection: stubModel,
        turns: [],
      },
    ],
  });
  let compactInput;
  const base = createChatHarness({
    path,
    directory: dir,
    models: [stubModel],
    compactHandler: async (input) => {
      compactInput = input.inputId;
    },
  });
  const { chat, calls, emit } = base;
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  const compaction = chat.compact(stubModel);
  await settleUntil(() => Boolean(compactInput) && chat.snapshot().compaction?.status === 'running');
  const queued = await chat.send({ text: 'after compact', model: stubModel, mode: 'queue' });
  await assert.rejects(chat.sendQueuedNow(queued.id), /Wait for/);
  emit('compaction.started', { reason: 'manual', inputId: compactInput });
  emit('compaction.completed', { reason: 'manual', inputId: compactInput });
  await compaction;
  await settleUntil(() => calls.startTurn.length === 1);
  assert.equal(calls.startTurn.length, 1);
  assert.match(calls.startTurn[0].message.text, /after compact/);
  assert.equal(chat.snapshot().current.queue.length, 0);
  await chat.stop();
});
test('automatic compaction blocks steering and queues instead', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-steer-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { chat, calls, emit } = createChatHarness({ path, directory: dir, models: [stubModel] });
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  emit('compaction.started', { reason: 'auto' });
  assert.equal(chat.snapshot().compaction.status, 'running');
  assert.equal(chat.snapshot().canSteer, false);
  const result = await chat.send({ text: 'during auto compact', model: stubModel, mode: 'steer' });
  assert.equal(result.queued, true);
  assert.equal(calls.steer.length, 0);
  assert.equal(chat.snapshot().current.queue[0].text, 'during auto compact');
  emit('compaction.completed', { reason: 'auto' });
  assert.equal(chat.snapshot().canSteer, true);
  await chat.stop();
  chat.close();
});

test('editing a queued message blocks auto-drain until the edit is saved', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-queue-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { chat, calls, emit } = createChatHarness({ path, directory: dir, models: [stubModel] });
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  const queued = await chat.send({ text: 'old text', model: stubModel, mode: 'queue' });
  const editing = chat.beginQueuedEdit(queued.id);
  assert.equal(editing.id, queued.id);
  emit('turn.completed', { status: 'completed' });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(calls.startTurn.length, 1);
  assert.equal(chat.snapshot().current.queue.length, 1);
  chat.editQueued(queued.id, { text: 'new text', attachments: [] });
  await settleUntil(() => calls.startTurn.length === 2);
  assert.equal(calls.startTurn.length, 2);
  assert.match(calls.startTurn[1].message.text, /new text/);
  assert.doesNotMatch(calls.startTurn[1].message.text, /old text/);
  await chat.stop();
  chat.close();
});

test('cancelling a queued edit resumes drain with the original message', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-queue-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { chat, calls, emit } = createChatHarness({ path, directory: dir, models: [stubModel] });
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  const queued = await chat.send({ text: 'original', model: stubModel, mode: 'queue' });
  chat.beginQueuedEdit(queued.id);
  emit('turn.completed', { status: 'completed' });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(calls.startTurn.length, 1);
  chat.cancelQueuedEdit();
  await settleUntil(() => calls.startTurn.length === 2);
  assert.match(calls.startTurn[1].message.text, /original/);
  await chat.stop();
  chat.close();
});

test('closing with a queued message does not drain after teardown', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-queue-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { chat, calls } = createChatHarness({ path, directory: dir, models: [stubModel] });
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  await chat.send({ text: 'later', model: stubModel, mode: 'queue' });
  chat.finish(chat.run, 'stopped', 'GolemCode closed before this turn finished.');
  chat.close();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(calls.startTurn.length, 1);
});

test('failed direct send keeps a held queue paused', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-queue-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  seed(path, {
    current: 'c',
    records: [
      {
        id: 'c',
        directory: dir,
        title: 'C',
        updated: 1,
        session: 'native',
        selection: stubModel,
        turns: [],
        queueHeld: true,
      },
    ],
  });
  const store = new Store(path);
  store.saveQueue({
    id: 'c',
    queue: [{ id: 'q1', text: 'held', attachments: [], selection: stubModel, created: 1 }],
  });
  store.close();
  const harness = createChatHarness({
    path,
    directory: dir,
    models: [stubModel],
    startTurnError: () => new Error('offline'),
  });
  const { chat, calls } = harness;
  await chat.init();
  await chat.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(calls.startTurn.length, 0);
  await assert.rejects(chat.send({ text: 'direct', model: stubModel }), /offline/);
  assert.equal(chat.snapshot().current.queueHeld, true);
  assert.equal(chat.snapshot().current.queue.length, 1);
  assert.equal(chat.snapshot().current.turns.length, 0);
  const check = new Store(path);
  assert.equal(check.load().records[0].queueHeld, true);
  check.close();
  chat.close();
});
test('permission and form items record their creation timestamps', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const harness = createChatHarness({ path, directory: dir, models: [stubModel] });
  const { chat, emit } = harness;
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'ask me', model: stubModel });
  emit(
    'permission.requested',
    { request: { id: 'p1', name: 'shell', resources: ['ls'], save: [] } },
    { id: 'p1e', created: 1200 },
  );
  emit(
    'question.requested',
    {
      request: {
        id: 'f1',
        title: 'Question',
        questions: [
          {
            id: 'q',
            header: 'Q',
            question: 'Q',
            options: [],
            multiSelect: false,
            allowCustomAnswer: true,
            required: true,
          },
        ],
      },
    },
    { id: 'f1e', created: 1300 },
  );
  const items = chat.snapshot().current.turns[0].items;
  assert.equal(items.find((item) => item.id === 'p1').created, 1200);
  assert.equal(items.find((item) => item.id === 'f1').created, 1300);
  chat.close();
});
test('forms store normalized questions, serialize answers, and decline unsupported requests', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const harness = createChatHarness({ path, directory: dir, models: [stubModel] });
  const { chat, calls, emit } = harness;
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'ask', model: stubModel });
  const questions = [
    {
      id: 'q0',
      header: 'Color',
      question: 'Pick color',
      options: [{ label: 'Red', description: 'Red', value: 'Red' }],
      multiSelect: false,
      allowCustomAnswer: true,
      required: true,
    },
    {
      id: 'q1',
      header: 'Extras',
      question: 'Extras',
      options: [
        { label: 'A', description: 'A', value: 'A' },
        { label: 'B', description: 'B', value: 'B' },
      ],
      multiSelect: true,
      allowCustomAnswer: false,
      required: true,
      minSelections: 1,
    },
  ];
  emit('question.requested', { request: { id: 'f1', title: 'Questions', questions } });
  let item = chat.snapshot().current.turns[0].items.find((entry) => entry.id === 'f1');
  assert.equal(item.status, 'pending');
  assert.equal(item.dismissible, true);
  assert.deepEqual(
    item.questions.map((question) => question.id),
    ['q0', 'q1'],
  );

  await chat.reply({ id: 'f1', answer: { q0: 'Blue', q1: ['A', 'B'] } });
  assert.equal(calls.respond.at(-1).requestId, 'f1');
  assert.deepEqual(calls.respond.at(-1).answers, { q0: 'Blue', q1: ['A', 'B'] });
  item = chat.snapshot().current.turns[0].items.find((entry) => entry.id === 'f1');
  assert.equal(item.status, 'completed');
  assert.deepEqual(item.answer, { q0: 'Blue', q1: ['A', 'B'] });

  emit('question.requested', { request: { id: 'f2', title: 'Dismiss me', questions: [{ ...questions[0], id: 'q' }] } });
  await chat.reply({ id: 'f2', answer: null });
  assert.equal(calls.respond.at(-1).requestId, 'f2');
  assert.equal(calls.respond.at(-1).answers, null);
  assert.equal(chat.snapshot().current.turns[0].items.find((entry) => entry.id === 'f2').status, 'declined');

  emit('question.requested', {
    request: {
      id: 'f3',
      title: 'Bad',
      questions: [],
      error: "GolemCode can't show a number value. The question was declined.",
    },
  });
  emit('question.requested', {
    request: {
      id: 'f4',
      title: 'Empty',
      questions: [],
      error: "GolemCode can't show an empty form. The question was declined.",
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const bad = chat.snapshot().current.turns[0].items.find((entry) => entry.id === 'f3');
  const empty = chat.snapshot().current.turns[0].items.find((entry) => entry.id === 'f4');
  assert.equal(bad.status, 'declined');
  assert.match(bad.error, /number value/);
  assert.equal(empty.status, 'declined');
  assert.match(empty.error, /an empty form/);
  assert.equal(calls.respond.length, 2);

  chat.close();
  const store = new Store(path);
  const stored = store.load().records[0].turns[0].items.find((entry) => entry.id === 'f1');
  assert.deepEqual(stored.answer, { q0: 'Blue', q1: ['A', 'B'] });
  store.close();
});
test('tool events persist normalized file changes without leaking metadata', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const model = { providerID: 'test', id: 'demo', name: 'Demo', variants: [], images: false };
  const harness = createChatHarness({ path, directory: dir, models: [model] });
  const { chat, emit } = harness;
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'edit a file', model, attachments: [] });
  emit('tool.started', { toolId: 'tool:native:e1', name: 'edit' });
  emit('tool.input', {
    toolId: 'tool:native:e1',
    input: { filePath: 'sample.txt', oldString: 'old', newString: 'new' },
  });
  const entry = {
    file: 'sample.txt',
    status: 'modified',
    additions: 1,
    deletions: 1,
    patch: '@@ -1 +1 @@\n-old\n+new\n',
  };
  emit('tool.completed', {
    toolId: 'tool:native:e1',
    content: [{ type: 'text', text: 'Updated sample.txt' }],
    metadata: { secret: 'do-not-store', files: [entry], truncated: false },
  });
  const item = chat.snapshot().current.turns[0].items.find((tool) => tool.id === 'tool:native:e1');
  assert.deepEqual(item.fileChanges, [
    {
      path: 'sample.txt',
      status: 'modified',
      additions: 1,
      deletions: 1,
      patch: '@@ -1 +1 @@\n-old\n+new\n',
    },
  ]);
  assert.equal(JSON.stringify(item).includes('secret'), false);
  assert.equal(JSON.stringify(item).includes('truncated'), false);
  emit('text.completed', { textId: 'a:0', text: 'done' });
  emit('turn.completed', { status: 'completed' });
  chat.close();

  const restored = createChatHarness({ path, directory: dir, models: [model] }).chat;
  await restored.init();
  const restoredItem = restored.snapshot().current.turns[0].items.find((tool) => tool.id === 'tool:native:e1');
  assert.deepEqual(restoredItem.fileChanges, item.fileChanges);
  restored.close();
});

test('startTurn retries once when open/start reports provider.not_found and persists fresh native thread', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-retry-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const harness = createChatHarness({
    path,
    directory: dir,
    models: [stubModel],
    nextNativeId: (_input, count) => 'native-' + count,
    startTurnError: (input) =>
      input.nativeThreadId === 'native-1' ? providerError(PROVIDER_ERROR_CODES.NOT_FOUND, 'stale') : null,
  });
  const chat = harness.chat;
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'hi', model: stubModel });
  assert.equal(harness.calls.openThread.length, 2);
  assert.equal(harness.calls.startTurn.length, 2);
  assert.equal(harness.calls.startTurn[0].nativeThreadId, 'native-1');
  assert.equal(harness.calls.startTurn[1].nativeThreadId, 'native-2');
  assert.equal(chat.snapshot().current.session, 'native-2');
  assert.equal(chat.snapshot().current.providerThreads[0].nativeThreadId, 'native-2');
  chat.close();
});

test('provider event stream loss fails active turn and clears pending requests', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-lost-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const harness = createChatHarness({ path, directory: dir, models: [stubModel] });
  const { chat, calls, emit } = harness;
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'running', model: stubModel });
  emit('permission.requested', { request: { id: 'p1', name: 'shell', resources: ['ls'], save: [] } });
  emit('question.requested', {
    request: {
      id: 'f1',
      title: 'Q',
      questions: [
        {
          id: 'q',
          header: 'Q',
          question: 'Q',
          options: [],
          multiSelect: false,
          allowCustomAnswer: true,
          required: true,
        },
      ],
    },
  });
  harness.lose(new Error('lost'));
  await settleUntil(() => !chat.snapshot().busy);
  const turn = chat.snapshot().current.turns[0];
  assert.equal(turn.status, 'failed');
  assert.equal(turn.error, 'The provider event stream disconnected. Review the partial reply and try again.');
  assert.equal(turn.items.find((item) => item.id === 'p1').status, 'stopped');
  assert.equal(turn.items.find((item) => item.id === 'f1').status, 'stopped');
  assert.equal(calls.stop.length, 1);
  chat.close();
});

test('steer rejection maps provider.request_gone to queued follow-up', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-steer-gone-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const harness = createChatHarness({ path, directory: dir, models: [stubModel] });
  const { chat, calls } = harness;
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  harness.state.steerError = () => providerError(PROVIDER_ERROR_CODES.REQUEST_GONE, 'gone');
  const result = await chat.send({ text: 'later steer', model: stubModel, mode: 'steer' });
  assert.equal(result.queued, true);
  assert.equal(calls.steer.length, 1);
  assert.equal(
    chat.snapshot().current.turns[0].items.some((item) => item.kind === 'steer'),
    false,
  );
  assert.equal(chat.snapshot().current.queue.length, 1);
  assert.equal(chat.snapshot().current.queue[0].text, 'later steer');
  chat.close();
});

test('compact missing thread and busy thread show generic provider copy', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-compact-copy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const model = { ...stubModel, variants: [] };
  seed(path, {
    current: 'existing',
    records: [{ id: 'existing', directory: dir, title: 'Existing', updated: 1, session: 'native', turns: [] }],
  });
  const harness = createChatHarness({ path, directory: dir, models: [model] });
  const chat = harness.chat;
  await chat.init();
  await chat.refresh();
  harness.state.compactError = providerError(PROVIDER_ERROR_CODES.NOT_FOUND, 'missing');
  await assert.rejects(
    chat.compact(model),
    /The provider could not find this session\. Start a new chat to continue\./,
  );
  harness.state.compactError = providerError(PROVIDER_ERROR_CODES.THREAD_BUSY, 'busy');
  await assert.rejects(chat.compact(model), /This chat is still running\. Try again shortly\./);
  chat.close();
});

test('steerable requires provider steering capability', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-steer-cap-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const harness = createChatHarness({
    path,
    directory: dir,
    models: [stubModel],
    capabilities: { steering: false },
  });
  const { chat, calls } = harness;
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  assert.equal(chat.snapshot().canSteer, false);
  const result = await chat.send({ text: 'queued instead', model: stubModel, mode: 'steer' });
  assert.equal(result.queued, true);
  assert.equal(calls.steer.length, 0);
  assert.equal(chat.snapshot().current.queue[0].text, 'queued instead');
  chat.close();
});

test('summary generation routes through provider registry and rejects providers without textGeneration capability', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-summary-provider-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'chats.db');
  seed(dbPath, {
    current: 'root',
    records: [
      {
        id: 'root',
        directory: dir,
        title: 'Root',
        updated: 1,
        session: 'native',
        selection: stubModel,
        turns: [
          {
            id: 't1',
            text: 'Fix login',
            attachments: [],
            status: 'completed',
            model: 'Demo',
            created: 1,
            finished: 2,
            items: [{ id: 'text', kind: 'text', text: 'Done' }],
          },
        ],
      },
    ],
  });
  const harness = createChatHarness({
    path: dbPath,
    directory: dir,
    models: [stubModel],
    generatedText: () => JSON.stringify({ summary: 'Fixing login.', title: 'Login fix' }),
  });
  await harness.chat.init();
  await harness.chat.refresh();
  const result = await harness.chat.updateThreadSummary('root');
  assert.equal(result.status, 'updated');
  assert.equal(result.title, 'Login fix');
  assert.equal(result.summary, 'Fixing login.');
  assert.equal(harness.calls.generateText.length, 1);
  assert.equal(harness.calls.generateText[0].directory, resolve(dir));
  assert.equal(harness.calls.generateText[0].selection.instanceId, 'opencode');
  assert.equal(harness.calls.generateText[0].selection.providerID, 'test');
  assert.equal(harness.calls.generateText[0].selection.id, 'demo');
  assert.match(harness.calls.generateText[0].prompt, /Write the summary first/);
  harness.chat.close();

  const unsupported = createChatHarness({
    path: dbPath,
    directory: dir,
    models: [stubModel],
    capabilities: { textGeneration: false },
    generatedText: () => JSON.stringify({ summary: 'Should not run.', title: 'Nope' }),
  });
  await unsupported.chat.init();
  await unsupported.chat.refresh();
  const rejected = await unsupported.chat.updateThreadSummary('root');
  assert.deepEqual(rejected, {
    status: 'failed',
    title: 'Login fix',
    summary: 'Fixing login.',
    message: 'This provider cannot summarize this thread.',
  });
  assert.equal(unsupported.calls.generateText.length, 0);
  unsupported.chat.close();
});

test('snapshot exposes provider snapshots and background compaction capability', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-provider-snapshot-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'chats.db');
  const unsupported = createChatHarness({
    path: dbPath,
    directory: dir,
    models: [stubModel],
    capabilities: { backgroundCompaction: false },
  });
  await unsupported.chat.init();
  await unsupported.chat.refresh();
  let snapshot = unsupported.chat.snapshot();
  assert.equal(snapshot.providers.length, 1);
  assert.equal(snapshot.providers[0].instanceId, 'opencode');
  assert.equal(snapshot.providers[0].status, 'ready');
  assert.equal(snapshot.backgroundCompaction.supported, false);
  assert.throws(
    () => unsupported.chat.setBackgroundCompaction(false),
    /Background compaction is not supported by any provider/,
  );
  unsupported.chat.close();

  const supported = createChatHarness({
    path: join(dir, 'supported.db'),
    directory: dir,
    models: [stubModel],
    capabilities: { backgroundCompaction: true },
  });
  await supported.chat.init();
  await supported.chat.refresh();
  snapshot = supported.chat.snapshot();
  assert.equal(snapshot.backgroundCompaction.supported, true);
  supported.chat.setBackgroundCompaction(false);
  assert.equal(supported.chat.snapshot().backgroundCompaction.enabled, false);
  assert.deepEqual(supported.calls.configureBackgroundCompaction, [true, false]);
  assert.equal(supported.calls.configureBackgroundCompaction.at(-1), false);
  const stored = new Store(join(dir, 'supported.db'));
  assert.equal(stored.getMeta('background_compaction'), 'off');
  stored.close();
  supported.chat.close();
});

test('registers Codex async forms only on the matching thread and provider turn', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { chat, emit, state } = createChatHarness({
    path: join(dir, 'chats.db'),
    directory: dir,
    models: [stubModel],
  });
  t.after(() => chat.close());
  state.messageId = 'native-turn';
  const ask = (id, providerTurnId, threadId) =>
    emit('question.requested', {
      providerTurnId,
      ...(threadId ? { threadId } : {}),
      request: {
        id,
        answerChannel: 'codex-async',
        questions: [{ id: 'q', question: 'Which color?', options: [] }],
      },
    });
  state.startTurnHook = () => ask('early', 'native-turn');
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'ask', model: stubModel });
  ask('early', 'native-turn');
  ask('stale', 'previous-turn');
  ask('other-thread', 'native-turn', 'other-thread');
  const forms = chat.snapshot().current.turns[0].items.filter(({ kind }) => kind === 'form');
  assert.deepEqual(
    forms.map(({ id, answerChannel }) => ({ id, answerChannel })),
    [{ id: 'early', answerChannel: 'codex-async' }],
  );
});

test('completed Codex async forms survive reopen and dismiss locally on their owning thread', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-async-form-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const create = () => createChatHarness({ path: join(dir, 'chats.db'), directory: dir, models: [stubModel] });
  let harness = create();
  const sendQuestion = async (id) => {
    await harness.chat.send({ text: 'ask ' + id, model: stubModel });
    harness.emit('question.requested', {
      request: {
        id,
        answerChannel: 'codex-async',
        questions: [{ id: 'q', question: 'Which color?', options: [] }],
      },
    });
  };
  await harness.chat.init();
  await harness.chat.refresh();
  await sendQuestion('keep');
  const owner = harness.chat.snapshot().current.id;
  harness.emit('question.requested', {
    request: { id: 'blocking', questions: [{ id: 'q', question: 'Blocking?', options: [] }] },
  });
  harness.emit('turn.completed', { status: 'completed' });
  harness.emit('turn.completed', { status: 'completed' });
  await sendQuestion('failed');
  harness.emit('turn.completed', { status: 'failed' });
  await sendQuestion('stopped');
  harness.emit('turn.completed', { status: 'stopped' });
  harness.chat.close();

  harness = create();
  t.after(() => harness.chat.close());
  await harness.chat.init();
  await harness.chat.refresh();
  harness.chat.open(owner);
  const forms = () =>
    harness.chat.snapshot().current.turns.flatMap(({ items }) => items.filter((item) => item.kind === 'form'));
  assert.deepEqual(
    forms().map(({ id, status }) => [id, status]),
    [
      ['keep', 'pending'],
      ['blocking', 'stopped'],
      ['failed', 'stopped'],
      ['stopped', 'stopped'],
    ],
  );

  harness.chat.open(null);
  await sendQuestion('other');
  const other = harness.chat.snapshot().current.id;
  harness.emit('turn.completed', { status: 'completed' });
  await harness.chat.reply({ chatId: other, id: 'keep', answer: null });
  assert.equal(forms().find(({ id }) => id === 'other').status, 'pending');
  await harness.chat.reply({ chatId: owner, id: 'keep', answer: null });
  await harness.chat.reply({ chatId: owner, id: 'keep', answer: null });
  assert.equal(harness.calls.respond.length, 0);
  assert.equal(forms().find(({ id }) => id === 'other').status, 'pending');
  harness.chat.open(owner);
  assert.equal(forms().find(({ id }) => id === 'keep').status, 'declined');
  const stored = new Store(join(dir, 'chats.db'));
  try {
    const records = stored.load().records;
    assert.equal(records.find(({ id }) => id === owner).turns[0].items[0].status, 'declined');
    assert.equal(records.find(({ id }) => id === other).turns[0].items[0].status, 'pending');
  } finally {
    stored.close();
  }
  harness.chat.remove(owner);
  harness.chat.open(other);
  assert.equal(forms().find(({ id }) => id === 'other').status, 'pending');
});

test('sends a Codex async answer once as a new turn on the original native thread', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-async-answer-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { chat, emit, calls, state } = createChatHarness({
    path: join(dir, 'chats.db'),
    directory: dir,
    models: [stubModel],
  });
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'ask', model: stubModel });
  const id = chat.snapshot().current.id;
  const answer = { q: 'Green unique' };
  const reply = () => chat.reply({ chatId: id, id: 'form', answer });
  const form = () => chat.snapshot().current.turns[0].items[0];
  emit('question.requested', {
    request: {
      id: 'form',
      answerChannel: 'codex-async',
      questions: [{ id: 'q', question: 'Which color?', options: [], required: true }],
    },
  });
  await assert.rejects(reply(), /wait/i);
  assert.equal(form().status, 'pending');
  assert.equal(calls.startTurn.length, 1);
  await chat.send({ text: 'queued separately', model: stubModel });
  chat.current.queueHeld = true;
  emit('turn.completed', { status: 'completed' });
  const providerThread = chat.current.providerThreads[0];
  const originalNativeId = providerThread.nativeThreadId;
  providerThread.nativeThreadId = 'replacement';
  await assert.rejects(reply(), /original Codex thread/i);
  assert.equal(calls.startTurn.length, 1);
  providerThread.nativeThreadId = originalNativeId;
  await assert.rejects(chat.reply({ chatId: id, id: 'form', answer: { other: 'Green' } }), /answer/i);
  let release;
  state.startTurnGate = new Promise((resolve) => {
    release = resolve;
  });
  const delivery = reply();
  await reply();
  release();
  await delivery;
  assert.equal(calls.startTurn.length, 2);
  assert.equal(calls.startTurn[1].nativeThreadId, calls.startTurn[0].nativeThreadId);
  assert.equal(calls.startTurn[1].threadId, id);
  assert.match(calls.startTurn[1].message.text, /Which color\?.*Green unique/);
  assert.equal(calls.respond.length, 0);
  assert.equal(form().status, 'completed');
  assert.deepEqual(form().answer, answer);
  assert.equal(chat.current.queueHeld, true);
  assert.deepEqual(
    chat.current.queue.map(({ text }) => text),
    ['queued separately'],
  );
});

test('uncertain Codex answer dispatch is persisted and cannot be sent again', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-async-uncertain-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { chat, emit, calls, state } = createChatHarness({
    path: join(dir, 'chats.db'),
    directory: dir,
    models: [stubModel],
  });
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'ask', model: stubModel });
  emit('question.requested', {
    request: {
      id: 'form',
      answerChannel: 'codex-async',
      questions: [{ id: 'q', question: 'Which color?', options: [], required: true }],
    },
  });
  emit('turn.completed', { status: 'completed' });
  const reply = () => chat.reply({ id: 'form', answer: { q: 'Blue' } });
  state.startTurnError = providerError(PROVIDER_ERROR_CODES.THREAD_BUSY, 'Still busy');
  await assert.rejects(reply(), /busy/i);
  assert.equal(chat.snapshot().current.turns[0].items[0].status, 'pending');
  state.startTurnError = new Error('Codex did not answer turn/start in time.');
  await assert.rejects(reply(), /unconfirmed/i);
  await reply();
  assert.equal(calls.startTurn.length, 3);
  const store = new Store(join(dir, 'chats.db'));
  try {
    assert.equal(store.load().records[0].turns[0].items[0].status, 'unconfirmed');
  } finally {
    store.close();
  }
});
