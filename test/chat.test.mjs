import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Chat, PERMISSION_LEVELS, prepareAttachments, permissionRules } from '../src/engine/chat/index.mjs';
import { readEvents, modelCatalog } from '../src/engine/providers/opencode/index.mjs';
import { Store } from '../src/engine/storage/index.mjs';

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

const stubModel = { providerID: 'test', id: 'demo' };
const adapterStub = {
  async catalog() {
    return { version: '2.6.4', models: [stubModel] };
  },
  async connectEvents() {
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
  async prompt() {},
  async reply() {},
  async stop() {},
};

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
  const requests = [];
  const adapter = {
    ...adapterStub,
    async catalog() {
      return { version: '2.6.4', models: [model] };
    },
    async connectEvents() {
      return { close() {} };
    },
    async prompt(session, payload) {
      requests.push(payload);
    },
    async steer(session, inboxID, payload) {
      requests.push(payload);
    },
  };
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 9, 8, 7]);
  const jpeg = Buffer.from([255, 216, 255, 224, 1, 2, 3]);
  const chat = new Chat(adapter, path, dir);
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
  const firstImage = { ...turn.images[0] };
  const steerImage = { ...steer.images[0] };
  chat.close();

  const restored = new Chat(adapterStub, path, dir);
  t.after(() => restored.close());
  await restored.init();
  const restoredTurn = restored.snapshot().current.turns[0];
  assert.deepEqual(restoredTurn.images, [firstImage]);
  const restoredSteer = restoredTurn.items.find((item) => item.kind === 'steer');
  assert.deepEqual(restoredSteer.images, [steerImage]);
  assert.deepEqual([...restored.media(firstImage.id).bytes], [...png]);
  assert.deepEqual([...restored.media(steerImage.id).bytes], [...jpeg]);
  assert.equal(requests.length, 2);
});

test('turns route events, preserve receipts, and restore sessions from records', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const model = { providerID: 'test', id: 'demo', variants: ['high'] };
  const requests = [];
  let listener;
  let shouldReject = false;
  let permissionError = null;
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
    async setPermissions(...args) {
      requests.push(['permissions', ...args]);
      if (permissionError) throw permissionError;
    },
    async active() {
      return false;
    },
    async prompt(session, payload) {
      if (shouldReject) throw new Error('Provider rejected the prompt');
      requests.push([session, payload]);
    },
    async reply(...args) {
      requests.push(args);
    },
    async stop() {},
  };
  const chat = new Chat(adapter, path, dir);
  const event = (type, data, id = crypto.randomUUID(), created) =>
    listener({ type, id, created, data: { sessionID: 'native', ...data } });
  await chat.init();
  await chat.refresh();
  assert.equal(chat.snapshot().current.titleSource, 'initial');
  shouldReject = true;
  await assert.rejects(chat.send({ text: 'keep this', model }), /rejected/);
  assert.equal(chat.snapshot().current.turns.length, 0);
  shouldReject = false;
  await chat.send({ text: 'hello', model, attachments: [] });
  assert.throws(() => chat.pick({ providerID: 'test', id: 'demo' }), /running turn/);
  event('session.execution.started', {});
  event('session.text.delta', { sessionID: 'other', delta: 'wrong' });
  event('session.reasoning.delta', { delta: 'private reasoning' });
  event('session.text.delta', { assistantMessageID: 'a', ordinal: 0, delta: 'he' }, 'repeat');
  event('session.text.delta', { assistantMessageID: 'a', ordinal: 0, delta: 'he' }, 'repeat');
  assert.equal(chat.snapshot().current.turns[0].items[0].text, 'he');
  event('session.reasoning.started', { assistantMessageID: 'r', ordinal: 0 }, 'rs', 1000);
  event('session.reasoning.delta', { assistantMessageID: 'r', ordinal: 0, delta: 'thinking ' }, 'rd1', 1100);
  event('session.reasoning.delta', { assistantMessageID: 'r', ordinal: 0, delta: 'hard' }, 'rd2', 1200);
  event('session.reasoning.ended', { assistantMessageID: 'r', ordinal: 0, text: 'thinking hard' }, 're', 2500);
  const thought = chat.snapshot().current.turns[0].items[1];
  assert.equal(thought.kind, 'reasoning');
  assert.equal(thought.text, 'thinking hard');
  assert.equal(thought.status, 'completed');
  assert.equal(thought.created, 1000);
  assert.equal(thought.finished, 2500);
  event('session.tool.input.started', { id: 'call_1', name: 'bash' });
  event('session.tool.called', { id: 'call_1', input: { command: 'echo hi' } });
  event('session.tool.success', { id: 'call_1', content: [{ type: 'text', text: 'hi\n' }] });
  event('session.created', { sessionID: 'child-1', parentID: 'native' });
  event('session.tool.input.started', { sessionID: 'child-1', id: 'call_1', name: 'read' });
  event('session.tool.called', { sessionID: 'child-1', id: 'call_1', input: { path: 'a.js' } });
  event('session.tool.success', { sessionID: 'child-1', id: 'call_1', content: [{ type: 'text', text: 'file body' }] });
  event('session.tool.input.started', { id: 'call_2', name: 'edit' });
  event('session.tool.failed', { id: 'call_2', error: { type: 'Tool.Error', message: 'permission denied' } });
  const tools = chat.snapshot().current.turns[0].items.filter((item) => item.kind === 'tool');
  assert.equal(tools.length, 3);
  assert.equal(tools[0].id, 'tool:native:call_1');
  assert.deepEqual(tools[0].input, { command: 'echo hi' });
  assert.equal(tools[0].output, 'hi\n');
  assert.equal(tools[0].status, 'completed');
  assert.equal(tools[1].id, 'tool:child-1:call_1');
  assert.equal(tools[1].output, 'file body');
  assert.equal(tools[2].status, 'failed');
  assert.equal(tools[2].error, 'permission denied');
  event('permission.asked', { id: 'p', action: 'shell', resources: ['echo hello'] });
  await chat.reply({ id: 'p', decision: 'once' });
  assert.deepEqual(requests.at(-1), ['native', 'permission', 'p', 'once']);
  event('permission.asked', { id: 'p2', action: 'shell', resources: ['rm -rf build'], save: ['rm -rf *'] });
  await chat.reply({ id: 'p2', decision: 'always' });
  assert.deepEqual(requests.at(-1), ['native', 'permission', 'p2', 'always']);
  event('permission.asked', { id: 'p3', action: 'edit', resources: ['src/a.js'] });
  await assert.rejects(chat.reply({ id: 'p3', decision: 'bogus' }), /approval decision/);
  event('form.created', { form: { id: 'f', sessionID: 'native', fields: [{ key: 'q', type: 'string' }] } });
  await chat.reply({ id: 'f', answer: { q: 'yes' } });
  assert.deepEqual(requests.at(-1), ['native', 'form', 'f', { q: 'yes' }]);
  event('session.text.ended', { assistantMessageID: 'a', ordinal: 0, text: 'hello' });
  event('session.execution.succeeded', {});
  const restored = new Chat(adapter, path, dir);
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
  permissionError = Object.assign(new Error('OpenCode returned HTTP 500.'), { status: 500 });
  await restored.setPermission('auto-accept-edits');
  assert.equal(restored.snapshot().error, 'OpenCode returned HTTP 500.');
  permissionError = null;
  await restored.setPermission('full-access');
  assert.equal(restored.snapshot().error, undefined);
  assert.deepEqual(permissionRules('full-access').at(-1), { action: 'question', resource: '*', effect: 'deny' });
  assert.deepEqual(
    PERMISSION_LEVELS.filter((level) => level.isDefault).map((level) => level.id),
    ['full-access'],
  );
  assert.equal(permissionRules('bogus'), permissionRules('full-access'));
  assert.equal(permissionRules('auto'), permissionRules('full-access'));
  restored.error = 'stale error';
  await restored.send({ text: 'again', model });
  assert.equal(restored.snapshot().error, undefined);
  assert.equal(requests.at(-1)[0], 'native');
  assert.deepEqual(requests.at(-2), ['permissions', 'native', permissionRules('full-access')]);
  await restored.stop();
  assert.equal(restored.snapshot().current.turns.at(-1).status, 'stopped');
  chat.close();
  restored.close();
});

test('send recovers transparently when the stored session is gone', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const model = { providerID: 'test', id: 'demo' };
  const requests = [];
  const creates = [];
  let listener;
  let failSelect = true;
  let failCreate = false;
  let created = 0;
  const adapter = {
    async catalog() {
      return { version: '2.6.4', models: [model] };
    },
    async connectEvents(fn) {
      listener = fn;
      return { close() {} };
    },
    async create(directory, selection, permissions) {
      creates.push([directory, selection, permissions]);
      if (failCreate) throw new Error('create failed');
      created += 1;
      return 'fresh-' + created;
    },
    async select(id) {
      requests.push(['select', id]);
      if (failSelect) {
        failSelect = false;
        throw Object.assign(new Error('OpenCode returned HTTP 404.'), { status: 404 });
      }
    },
    async setPermissions(...args) {
      requests.push(['permissions', ...args]);
    },
    async active() {
      return false;
    },
    async prompt(id, payload) {
      requests.push(['prompt', id, payload]);
    },
    async reply() {},
    async stop() {},
  };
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
  const chat = new Chat(adapter, path, dir);
  await chat.init();
  await chat.refresh();
  const event = (type, data, id = crypto.randomUUID()) =>
    listener({ type, id, data: { sessionID: 'fresh-1', ...data } });

  await chat.send({ text: 'hi', model, attachments: [] });
  assert.equal(chat.snapshot().current.session, 'fresh-1');
  assert.deepEqual(requests[0], ['select', 'old-session']);
  assert.deepEqual(creates[0][1], model);
  assert.deepEqual(requests.at(-1)[0], 'prompt');
  assert.equal(requests.at(-1)[1], 'fresh-1');
  event('session.execution.started', {});
  event('session.text.ended', { assistantMessageID: 'a', ordinal: 0, text: 'recovered' });
  event('session.execution.succeeded', {});
  assert.equal(chat.snapshot().current.turns.at(-1).status, 'completed');
  assert.equal(chat.snapshot().error, undefined);

  failSelect = true;
  failCreate = true;
  await assert.rejects(chat.send({ text: 'again', model, attachments: [] }), /create failed/);
  assert.equal(chat.snapshot().current.turns.length, 1);
  chat.close();
});

test('rename and remove manage chat records', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const model = { providerID: 'test', id: 'demo' };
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
      return 's-new';
    },
    async select() {},
    async setPermissions() {},
    async active() {
      return false;
    },
    async prompt() {},
    async reply() {},
    async stop() {},
  };
  seed(path, {
    records: [
      { id: 'a', directory: dir, title: 'Alpha', updated: 1, turns: [], session: 's-a' },
      { id: 'b', directory: dir, title: 'Beta', updated: 2, turns: [], session: 's-b' },
    ],
    current: 'a',
  });
  const chat = new Chat(adapter, path, dir);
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

  listener({ type: 'session.execution.started', id: 'e1', data: { sessionID: 's-a' } });
  listener({ type: 'session.execution.succeeded', id: 'e2', data: { sessionID: 's-a' } });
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
  const chat = new Chat(adapterStub, path, dir);
  await chat.init();
  const state = chat.snapshot();
  assert.equal(state.storageError, undefined);
  assert.equal(state.current.id, 'legacy');
  assert.equal(state.current.session, 'ses_legacy');
  assert.equal(state.current.permission, 'supervised');
  assert.equal(state.current.turns.length, 1);
  chat.close();
  const reopened = new Chat(adapterStub, path, dir);
  await reopened.init();
  assert.equal(reopened.snapshot().current.id, 'legacy');
  reopened.close();
});

test('init preserves corrupt legacy JSON and marks storage read-only', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  await writeFile(join(dir, 'chats.json'), '{ broken');
  const chat = new Chat(adapterStub, path, dir);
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
  const chat = new Chat(adapterStub, path, dir);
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
  const model = { providerID: 'test', id: 'demo' };
  const chat = new Chat(adapterStub, path, dir);
  await chat.init();
  await chat.refresh();
  let listener;
  chat.adapter.connectEvents = async (fn) => {
    listener = fn;
    return { close() {} };
  };
  await chat.send({ text: 'work', model });
  const event = (type, data) => listener({ type, id: crypto.randomUUID(), data: { sessionID: 'native', ...data } });
  event('session.execution.started', {});
  event('session.text.ended', { assistantMessageID: 'a', ordinal: 0, text: 'partial answer' });
  event('session.tool.input.started', { id: 'c1', name: 'bash' });
  event('session.tool.called', { id: 'c1', input: { command: 'ls' } });
  event('session.tool.success', { id: 'c1', content: [{ type: 'text', text: 'file.js\n' }] });
  event('permission.asked', { id: 'p1', action: 'shell', resources: ['ls'], save: [] });
  chat.close();

  const restored = new Chat(adapterStub, path, dir);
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
  const model = { providerID: 'test', id: 'demo' };
  const chat = new Chat(adapterStub, path, dir);
  await chat.init();
  await chat.refresh();
  let listener;
  chat.adapter.connectEvents = async (fn) => {
    listener = fn;
    return { close() {} };
  };
  await chat.send({ text: 'work', model });
  listener({ type: 'session.execution.started', id: 'e1', data: { sessionID: 'native' } });
  listener({
    type: 'session.text.delta',
    id: 'e2',
    data: { sessionID: 'native', assistantMessageID: 'b', ordinal: 0, delta: 'typing' },
  });
  chat.close();
  const restored = new Chat(adapterStub, path, dir);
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
  const chat = new Chat(adapterStub, join(dir, 'chats.db'), dir);
  await chat.init();
  chat.close();
  assert.doesNotThrow(() => chat.close());
});

test('init preserves a corrupt database and marks storage read-only', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  await writeFile(path, 'not a database');
  const chat = new Chat(adapterStub, path, dir);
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
  const model = { providerID: 'test', id: 'demo' };
  let stopCalls = 0;
  const adapter = {
    async catalog() {
      return { version: '2.6.4', models: [model] };
    },
    async connectEvents() {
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
    async prompt() {},
    async reply() {},
    async stop() {
      stopCalls += 1;
      throw new Error('OpenCode returned HTTP 500.');
    },
  };
  const chat = new Chat(adapter, join(dir, 'chats.db'), dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'hi', model, attachments: [] });
  await chat.stop();
  assert.equal(stopCalls, 1);
  assert.equal(chat.snapshot().busy, false);
  assert.equal(chat.snapshot().current.turns[0].status, 'stopped');
  chat.close();
});

test('stopping while prompt dispatch is pending stops once accepted', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const model = { providerID: 'test', id: 'demo' };
  let releasePrompt;
  let promptStarted = false;
  let stopCalls = 0;
  const gate = new Promise((resolve) => {
    releasePrompt = resolve;
  });
  const adapter = {
    async catalog() {
      return { version: '2.6.4', models: [model] };
    },
    async connectEvents() {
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
    async prompt() {
      promptStarted = true;
      await gate;
    },
    async reply() {},
    async stop() {
      stopCalls += 1;
    },
  };
  const chat = new Chat(adapter, join(dir, 'chats.db'), dir);
  await chat.init();
  await chat.refresh();
  const sending = chat.send({ text: 'hi', model, attachments: [] });
  while (!promptStarted) await Promise.resolve();
  await chat.stop();
  await chat.stop();
  releasePrompt();
  await sending;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(stopCalls, 1);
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
  const first = new Chat(adapterStub, path, dir);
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
  const second = new Chat(adapterStub, path, other);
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
  const chat = new Chat(adapterStub, path, dir);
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
  const chat = new Chat(adapterStub, path, dir);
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
  const chat = new Chat(adapterStub, join(dir, 'chats.db'), dir);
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
  const chat = new Chat(adapterStub, path, dir);
  await chat.init();
  await rm(dir, { recursive: true, force: true });
  await assert.rejects(chat.recoverStorage(), /could not move/i);
  assert.equal(chat.snapshot().storageRecoverable, true);
  assert.match(chat.snapshot().storageError, /could not move/i);
});

test('snapshot returns a live state view without deep cloning', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const chat = new Chat(adapterStub, join(dir, 'chats.db'), dir);
  await chat.init();
  const snapshot = chat.snapshot();
  assert.equal(snapshot.current, chat.current);
  assert.equal(snapshot.models, chat.models);
  chat.close();
});

test('replayed tool start events do not duplicate or reset tool rows', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const model = { providerID: 'test', id: 'demo' };
  const chat = new Chat(adapterStub, join(dir, 'chats.db'), dir);
  await chat.init();
  await chat.refresh();
  let listener;
  chat.adapter.connectEvents = async (fn) => {
    listener = fn;
    return { close() {} };
  };
  await chat.send({ text: 'hi', model, attachments: [] });
  const event = (type, data, id) => listener({ type, id, data: { sessionID: 'native', ...data } });
  const tools = () => chat.snapshot().current.turns[0].items.filter((item) => item.kind === 'tool');
  event('session.tool.input.started', { id: 'call_1', name: 'bash' }, 'e1');
  event('session.tool.input.started', { id: 'call_1', name: 'bash' }, 'e2');
  assert.equal(tools().length, 1);
  event('session.tool.called', { id: 'call_1', input: { command: 'echo hi' } }, 'e3');
  event('session.tool.success', { id: 'call_1', content: [{ type: 'text', text: 'hi' }] }, 'e4');
  event('session.tool.input.started', { id: 'call_1', name: 'bash' }, 'e5');
  assert.equal(tools().length, 1);
  assert.equal(tools()[0].status, 'completed');
  assert.equal(tools()[0].output, 'hi');
  chat.close();
});

test('late child sessions are adopted without session.created', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const model = { providerID: 'test', id: 'demo' };
  let listener;
  const lookups = [];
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
    async prompt() {},
    async reply() {},
    async stop() {},
    async session(id) {
      lookups.push(id);
      if (id === 'ghost') return { parentID: 'native' };
      if (id === 'grandchild') return { parentID: 'ghost' };
      if (id === 'foreign') return { parentID: 'elsewhere' };
      throw new Error('OpenCode returned HTTP 404.');
    },
  };
  const chat = new Chat(adapter, join(dir, 'chats.db'), dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'hi', model, attachments: [] });
  const event = (type, data, id) => listener({ type, id, data: { sessionID: 'native', ...data } });
  const tools = () => chat.snapshot().current.turns[0].items.filter((item) => item.kind === 'tool');
  event('session.tool.input.started', { sessionID: 'ghost', id: 'c1', name: 'read' }, 'g1');
  event('session.tool.called', { sessionID: 'ghost', id: 'c1', input: { path: 'a.js' } }, 'g2');
  event('session.tool.input.started', { sessionID: 'grandchild', id: 'c2', name: 'grep' }, 'gc1');
  event('session.tool.input.started', { sessionID: 'foreign', id: 'c3', name: 'bash' }, 'f1');
  event('session.tool.input.started', { sessionID: 'missing', id: 'c4', name: 'bash' }, 'm1');
  event('session.created', { sessionID: 'child-2', info: { parentID: 'native' } }, 'sc2');
  event('session.tool.input.started', { sessionID: 'child-2', id: 'c5', name: 'bash' }, 'c2a');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(
    tools()
      .map((tool) => tool.id)
      .sort(),
    ['tool:child-2:c5', 'tool:ghost:c1', 'tool:grandchild:c2'],
  );
  assert.deepEqual(tools().find((tool) => tool.id === 'tool:ghost:c1').input, { path: 'a.js' });
  assert.equal(lookups.filter((id) => id === 'ghost').length, 1);
  assert.equal(lookups.includes('child-2'), false);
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
  const chat = new Chat(adapterStub, path, dir);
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
  const chat = new Chat(adapterStub, path, dir);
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
  const chat = new Chat(adapterStub, path, dir);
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
  const calls = [];
  let listener;
  let lost;
  const adapter = {
    ...adapterStub,
    async catalog() {
      return { version: '2.6.4', models: [model] };
    },
    async connectEvents(fn, onLost) {
      listener = fn;
      lost = onLost;
      return {
        close() {
          calls.push('close');
        },
      };
    },
    async select(...args) {
      calls.push(['select', ...args]);
    },
    async compact(sessionID, inputID) {
      calls.push(['compact', sessionID]);
      listener({ type: 'session.compaction.started', data: { sessionID, inputID, reason: 'manual' } });
      listener({ type: 'session.compaction.ended', data: { sessionID: 'foreign', reason: 'manual' } });
      assert.equal(chat.snapshot().compaction.status, 'running');
      listener({ type: 'session.compaction.ended', data: { sessionID, reason: 'manual', text: 'Native summary' } });
      assert.equal(chat.snapshot().busy, true);
    },
    async stop(sessionID) {
      calls.push(['stop', sessionID]);
    },
    async prompt() {
      assert.fail('Compaction must never send a prompt');
    },
    async create() {
      assert.fail('Compaction must not create a new session');
    },
  };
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
  const chat = new Chat(adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await chat.compact(model);
  assert.deepEqual(calls, [['select', 'native', stubModel], ['compact', 'native'], 'close']);
  assert.equal(chat.snapshot().busy, false);
  assert.equal(chat.snapshot().compaction.status, 'completed');
  assert.deepEqual(chat.snapshot().current.turns, []);
  assert.equal(chat.snapshot().current.session, 'native');
  assert.doesNotMatch(JSON.stringify(chat.snapshot()), /Native summary/);

  adapter.compact = async () => {};
  await chat.compact(model);
  await chat.stop();
  assert.deepEqual(calls.slice(-2), [['stop', 'native'], 'close']);
  assert.equal(chat.snapshot().compaction.status, 'stopped');

  await chat.compact(model);
  lost();
  assert.equal(chat.snapshot().compaction.status, 'failed');
  assert.equal(chat.snapshot().busy, false);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  await chat.compact(model);
  t.mock.timers.tick(120_000);
  assert.equal(chat.snapshot().busy, false);
  assert.match(chat.snapshot().compaction.message, /did not confirm/);
  t.mock.timers.reset();

  adapter.compact = async () => {
    throw Object.assign(new Error('Missing'), { status: 404 });
  };
  await assert.rejects(chat.compact(model), /could not find this session/);
  assert.equal(chat.snapshot().current.session, 'native');
  chat.close();
});

test('auto compaction activity stays outside the transcript and clear preserves the old chat', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-compact-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const model = { ...stubModel, variants: [] };
  let listener;
  let sessions = 0;
  const adapter = {
    ...adapterStub,
    async catalog() {
      return { version: '2.6.4', models: [model] };
    },
    async create() {
      return 'session-' + ++sessions;
    },
    async connectEvents(fn) {
      listener = fn;
      return { close() {} };
    },
  };
  const chat = new Chat(adapter, join(dir, 'chats.db'), dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'first', model });
  const original = chat.snapshot().current;
  listener({ type: 'session.compaction.started', data: { sessionID: original.session, reason: 'auto' } });
  assert.equal(chat.snapshot().compaction.status, 'running');
  listener({
    type: 'session.compaction.ended',
    data: { sessionID: original.session, reason: 'auto', text: 'Summary' },
  });
  assert.equal(chat.snapshot().compaction.status, 'completed');
  assert.equal(original.turns[0].items.length, 1);
  assert.equal(original.turns[0].items[0].kind, 'compaction');
  assert.equal(original.turns[0].items[0].source, 'automatic');
  assert.equal(original.turns[0].items[0].status, 'completed');
  assert.doesNotMatch(JSON.stringify(original.turns[0].items), /Summary/);
  listener({ type: 'session.execution.succeeded', data: { sessionID: original.session } });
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
  let listener;
  const adapter = {
    ...adapterStub,
    async catalog() {
      return { version: '2.6.4', models: [model] };
    },
    async connectEvents(fn) {
      listener = fn;
      return { close() {} };
    },
    async compact(sessionID, inputID) {
      listener({ type: 'session.compaction.started', data: { sessionID, inputID, reason: 'manual' } });
      listener({ type: 'session.compaction.ended', data: { sessionID, reason: 'manual', text: 'Summary' } });
    },
  };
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
  const chat = new Chat(adapter, path, dir);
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

  const restored = new Chat(adapterStub, path, dir);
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
  let chat = new Chat(adapterStub, path, dir);
  await chat.init();
  assert.equal(chat.snapshot().followUpBehavior, 'steer');
  assert.equal(chat.snapshot().canSteer, false);
  assert.deepEqual(chat.snapshot().current.queue, []);
  assert.equal(chat.snapshot().current.queueHeld, false);
  chat.setFollowUpBehavior('queue');
  assert.equal(chat.snapshot().followUpBehavior, 'queue');
  assert.throws(() => chat.setFollowUpBehavior('bogus'), /follow-up/i);
  chat.close();
  chat = new Chat(adapterStub, path, dir);
  await chat.init();
  assert.equal(chat.snapshot().followUpBehavior, 'queue');
  chat.close();
});

function steerHarness() {
  let listener;
  const calls = { prompts: [], steers: [], cancelled: [], stops: [] };
  const adapter = {
    ...adapterStub,
    async connectEvents(fn) {
      listener = fn;
      return { close() {} };
    },
    async prompt(session, payload) {
      calls.prompts.push([session, payload]);
    },
    async steer(session, inboxID, payload) {
      calls.steers.push([session, inboxID, payload]);
    },
    async cancelInbox(session, inboxID) {
      calls.cancelled.push([session, inboxID]);
    },
    async stop(session) {
      calls.stops.push(session);
    },
  };
  return {
    adapter,
    calls,
    emit: (type, data, id = crypto.randomUUID()) => listener({ type, id, data: { sessionID: 'native', ...data } }),
  };
}

test('steering an active turn adds a pending steer item and marks delivery', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-steer-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { adapter, calls, emit } = steerHarness();
  const chat = new Chat(adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  assert.equal(chat.snapshot().canSteer, true);
  const result = await chat.send({ text: 'focus on tests', model: stubModel, mode: 'steer' });
  assert.equal(result.steered, true);
  assert.equal(calls.steers.length, 1);
  const [session, inboxID, body] = calls.steers[0];
  assert.equal(session, 'native');
  assert.match(inboxID, /^msg_golem_steer_/);
  assert.equal(body.text, 'focus on tests');
  const item = chat.snapshot().current.turns[0].items.find((entry) => entry.kind === 'steer');
  assert.equal(item.id, 'steer:' + inboxID);
  assert.equal(item.status, 'pending');
  assert.equal(item.text, 'focus on tests');
  emit('session.inbox.delivered', { inboxID });
  assert.equal(chat.snapshot().current.turns[0].items.find((entry) => entry.kind === 'steer').status, 'delivered');
  chat.close();
  const restored = new Chat(adapterStub, path, dir);
  await restored.init();
  const restoredItem = restored.snapshot().current.turns[0].items.find((entry) => entry.kind === 'steer');
  assert.equal(restoredItem.status, 'delivered');
  restored.close();
});

test('cancelled and pending steers reload as cancelled', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-steer-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { adapter, calls, emit } = steerHarness();
  const chat = new Chat(adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  await chat.send({ text: 'first steer', model: stubModel, mode: 'steer' });
  const firstInbox = calls.steers[0][1];
  emit('session.inbox.cancelled', { inboxID: firstInbox });
  assert.equal(chat.snapshot().current.turns[0].items.find((entry) => entry.kind === 'steer').status, 'cancelled');
  await chat.send({ text: 'second steer', model: stubModel, mode: 'steer' });
  chat.close();
  const restored = new Chat(adapterStub, path, dir);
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
  const { adapter, calls, emit } = steerHarness();
  adapter.steer = async () => {
    emit('session.execution.succeeded', {});
    throw Object.assign(new Error('turn already completed'), { status: 409 });
  };
  const chat = new Chat(adapter, path, dir);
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
  await settleUntil(() => calls.prompts.length === 2);
  assert.equal(calls.prompts.length, 2);
  assert.match(calls.prompts[1][1].text, /change plan/);
  assert.equal(chat.snapshot().current.queue.length, 0);
  assert.equal(chat.snapshot().current.turns.length, 2);
  await chat.stop();
  chat.close();
  const restored = new Chat(adapterStub, path, dir);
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
  const calls = [];
  const adapter = {
    ...adapterStub,
    async catalog() {
      return { version: '2.6.4', models: [model] };
    },
    async connectEvents() {
      return { close() {} };
    },
    async select(...args) {
      calls.push(['select', ...args]);
    },
    async compact(session) {
      calls.push(['compact', session]);
    },
    async steer(...args) {
      calls.push(['steer', ...args]);
    },
  };
  const path = join(dir, 'chats.db');
  seed(path, {
    current: 'existing',
    records: [{ id: 'existing', directory: dir, title: 'Existing', updated: 1, session: 'native', turns: [] }],
  });
  const chat = new Chat(adapter, path, dir);
  await chat.init();
  await chat.refresh();
  const compaction = chat.compact(model);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(chat.snapshot().compaction.status, 'running');
  assert.equal(chat.snapshot().canSteer, false);
  const result = await chat.send({ text: 'after compact', model, mode: 'steer' });
  assert.equal(result.queued, true);
  assert.equal(
    calls.some(([kind]) => kind === 'steer'),
    false,
  );
  assert.equal(chat.snapshot().current.queue[0].text, 'after compact');
  chat.stop();
  await compaction;
  chat.close();
});

test('stop cancels pending steers and calls cancelInbox', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-steer-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { adapter, calls } = steerHarness();
  const chat = new Chat(adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  await chat.send({ text: 'steer me', model: stubModel, mode: 'steer' });
  const inboxID = calls.steers[0][1];
  await chat.stop();
  assert.deepEqual(calls.stops, ['native']);
  assert.deepEqual(calls.cancelled, [['native', inboxID]]);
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
  const { adapter, calls, emit } = steerHarness();
  const chat = new Chat(adapter, path, dir);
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
  assert.equal(calls.prompts.length, 1);
  const queue = chat.snapshot().current.queue;
  assert.equal(queue.length, 1);
  assert.equal(queue[0].text, 'queued follow-up');
  assert.equal(queue[0].attachments[0].name, 'note.txt');
  assert.deepEqual(queue[0].selection, stubModel);
  emit('session.execution.succeeded', {});
  await settleUntil(() => calls.prompts.length === 2);
  assert.equal(calls.prompts.length, 2);
  assert.equal(calls.prompts[1][0], 'native');
  assert.match(calls.prompts[1][1].text, /queued follow-up/);
  assert.match(calls.prompts[1][1].text, /note\.txt/);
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
  const { adapter, calls } = steerHarness();
  const chat = new Chat(adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  assert.equal(chat.snapshot().current.queue.length, 1);
  await chat.refresh();
  await settleUntil(() => calls.prompts.length === 1);
  assert.equal(calls.prompts.length, 1);
  assert.equal(calls.prompts[0][0], 'native');
  assert.match(calls.prompts[0][1].text, /later/);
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
  const { adapter, calls } = steerHarness();
  const chat = new Chat(adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(calls.prompts.length, 0);
  assert.equal(chat.snapshot().current.queueHeld, true);
  await chat.sendQueuedNow('q1');
  assert.equal(calls.prompts.length, 1);
  assert.match(calls.prompts[0][1].text, /held follow-up/);
  assert.equal(chat.snapshot().current.queueHeld, false);
  await chat.stop();
});

test('queue edit, remove, and reorder validate and persist', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-queue-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { adapter, calls } = steerHarness();
  const chat = new Chat(adapter, path, dir);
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
  assert.equal(calls.prompts.length, 1);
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
  const { adapter, calls } = steerHarness();
  const chat = new Chat(adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  const queued = await chat.send({ text: 'now steer', model: stubModel, mode: 'queue' });
  const result = await chat.sendQueuedNow(queued.id);
  assert.equal(result.steered, true);
  assert.equal(calls.steers.length, 1);
  assert.equal(calls.steers[0][2].text, 'now steer');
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
  const first = steerHarness();
  let chat = new Chat(first.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  const queued = await chat.send({ text: 'after stop', model: stubModel, mode: 'queue' });
  await chat.stop();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(first.calls.prompts.length, 1);
  assert.equal(chat.snapshot().current.queueHeld, true);
  const check = new Store(path);
  const saved = check.load().records[0];
  assert.equal(saved.queueHeld, true);
  assert.equal(saved.queue[0].id, queued.id);
  check.close();
  chat.close();

  const second = steerHarness();
  chat = new Chat(second.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(second.calls.prompts.length, 0);
  await chat.sendQueuedNow(queued.id);
  assert.equal(second.calls.prompts.length, 1);
  assert.match(second.calls.prompts[0][1].text, /after stop/);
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
  const { adapter, calls, emit } = steerHarness();
  const chat = new Chat(adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(calls.prompts.length, 0);
  await chat.send({ text: 'direct message', model: stubModel });
  assert.equal(calls.prompts.length, 1);
  assert.match(calls.prompts[0][1].text, /direct message/);
  assert.equal(chat.snapshot().current.queueHeld, false);
  emit('session.execution.succeeded', {});
  await settleUntil(() => calls.prompts.length === 2);
  assert.equal(calls.prompts.length, 2);
  assert.match(calls.prompts[1][1].text, /queued after direct/);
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
  const { adapter, calls } = steerHarness();
  const chat = new Chat(adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await settleUntil(() => chat.snapshot().current.queueHeld === true);
  assert.equal(calls.prompts.length, 0);
  assert.equal(chat.snapshot().current.queueHeld, true);
  assert.equal(chat.snapshot().current.queue[0].id, 'q1');
  assert.match(chat.snapshot().error, /available model/);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(calls.prompts.length, 0);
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
  const base = steerHarness();
  const { calls } = base;
  let listener;
  let compactInput;
  base.adapter.connectEvents = async (fn) => {
    listener = fn;
    return { close() {} };
  };
  base.adapter.compact = async (session, inputID) => {
    compactInput = inputID;
  };
  const chat = new Chat(base.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  const compaction = chat.compact(stubModel);
  await settleUntil(() => Boolean(compactInput) && chat.snapshot().compaction?.status === 'running');
  const queued = await chat.send({ text: 'after compact', model: stubModel, mode: 'queue' });
  await assert.rejects(chat.sendQueuedNow(queued.id), /Wait for/);
  listener({
    type: 'session.compaction.started',
    data: { sessionID: 'native', inputID: compactInput, reason: 'manual' },
  });
  listener({ type: 'session.compaction.ended', data: { sessionID: 'native', reason: 'manual' } });
  await compaction;
  await settleUntil(() => calls.prompts.length === 1);
  assert.equal(calls.prompts.length, 1);
  assert.match(calls.prompts[0][1].text, /after compact/);
  assert.equal(chat.snapshot().current.queue.length, 0);
  await chat.stop();
});

test('automatic compaction blocks steering and queues instead', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-steer-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { adapter, calls, emit } = steerHarness();
  const chat = new Chat(adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  emit('session.compaction.started', { reason: 'auto' });
  assert.equal(chat.snapshot().compaction.status, 'running');
  assert.equal(chat.snapshot().canSteer, false);
  const result = await chat.send({ text: 'during auto compact', model: stubModel, mode: 'steer' });
  assert.equal(result.queued, true);
  assert.equal(calls.steers.length, 0);
  assert.equal(chat.snapshot().current.queue[0].text, 'during auto compact');
  emit('session.compaction.ended', { reason: 'auto' });
  assert.equal(chat.snapshot().canSteer, true);
  await chat.stop();
  chat.close();
});

test('editing a queued message blocks auto-drain until the edit is saved', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-queue-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { adapter, calls, emit } = steerHarness();
  const chat = new Chat(adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  const queued = await chat.send({ text: 'old text', model: stubModel, mode: 'queue' });
  const editing = chat.beginQueuedEdit(queued.id);
  assert.equal(editing.id, queued.id);
  emit('session.execution.succeeded', {});
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(calls.prompts.length, 1);
  assert.equal(chat.snapshot().current.queue.length, 1);
  chat.editQueued(queued.id, { text: 'new text', attachments: [] });
  await settleUntil(() => calls.prompts.length === 2);
  assert.equal(calls.prompts.length, 2);
  assert.match(calls.prompts[1][1].text, /new text/);
  assert.doesNotMatch(calls.prompts[1][1].text, /old text/);
  await chat.stop();
  chat.close();
});

test('cancelling a queued edit resumes drain with the original message', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-queue-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { adapter, calls, emit } = steerHarness();
  const chat = new Chat(adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  const queued = await chat.send({ text: 'original', model: stubModel, mode: 'queue' });
  chat.beginQueuedEdit(queued.id);
  emit('session.execution.succeeded', {});
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(calls.prompts.length, 1);
  chat.cancelQueuedEdit();
  await settleUntil(() => calls.prompts.length === 2);
  assert.match(calls.prompts[1][1].text, /original/);
  await chat.stop();
  chat.close();
});

test('closing with a queued message does not drain after teardown', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-queue-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { adapter, calls } = steerHarness();
  const chat = new Chat(adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'start', model: stubModel });
  await chat.send({ text: 'later', model: stubModel, mode: 'queue' });
  chat.finish(chat.run, 'stopped', 'GolemCode closed before this turn finished.');
  chat.close();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(calls.prompts.length, 1);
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
  const { adapter, calls } = steerHarness();
  adapter.prompt = async () => {
    throw new Error('offline');
  };
  const chat = new Chat(adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(calls.prompts.length, 0);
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
  const chat = new Chat(adapterStub, path, dir);
  let listener;
  chat.adapter.connectEvents = async (fn) => {
    listener = fn;
    return { close() {} };
  };
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'ask me', model: stubModel });
  const event = (type, data, id, created) => listener({ type, id, created, data: { sessionID: 'native', ...data } });
  event('permission.asked', { id: 'p1', action: 'shell', resources: ['ls'], save: [] }, 'p1e', 1200);
  event('form.created', { form: { id: 'f1', sessionID: 'native', title: 'Question', fields: [] } }, 'f1e', 1300);
  const items = chat.snapshot().current.turns[0].items;
  assert.equal(items.find((item) => item.id === 'p1').created, 1200);
  assert.equal(items.find((item) => item.id === 'f1').created, 1300);
  chat.close();
});

test('forms store normalized questions, serialize answers, and decline unsupported requests', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const requests = [];
  let listener;
  const adapter = {
    ...adapterStub,
    async connectEvents(fn) {
      listener = fn;
      return { close() {} };
    },
    async reply(...args) {
      requests.push(args);
    },
  };
  const chat = new Chat(adapter, path, dir);
  const event = (type, data, id = crypto.randomUUID()) =>
    listener({ type, id, data: { sessionID: 'native', ...data } });
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'ask', model: stubModel });

  event('form.created', {
    form: {
      id: 'f1',
      sessionID: 'native',
      title: 'Questions',
      fields: [
        {
          key: 'q0',
          type: 'string',
          title: 'Color',
          description: 'Pick color',
          custom: true,
          options: [{ label: 'Red', description: 'Red', value: 'Red' }],
        },
        {
          key: 'q1',
          type: 'multiselect',
          title: 'Extras',
          options: [
            { label: 'A', value: 'A' },
            { label: 'B', value: 'B' },
          ],
          minItems: 1,
        },
      ],
    },
  });
  let item = chat.snapshot().current.turns[0].items.find((entry) => entry.id === 'f1');
  assert.equal(item.status, 'pending');
  assert.equal(item.dismissible, true);
  assert.deepEqual(
    item.questions.map((question) => question.id),
    ['q0', 'q1'],
  );

  await chat.reply({ id: 'f1', answer: { q0: 'Blue', q1: ['A', 'B'] } });
  assert.deepEqual(requests.at(-1), ['native', 'form', 'f1', { q0: 'Blue', q1: ['A', 'B'] }]);
  item = chat.snapshot().current.turns[0].items.find((entry) => entry.id === 'f1');
  assert.equal(item.status, 'completed');
  assert.deepEqual(item.answer, { q0: 'Blue', q1: ['A', 'B'] });

  event('form.created', {
    form: {
      id: 'f2',
      sessionID: 'native',
      title: 'Dismiss me',
      fields: [{ key: 'q', type: 'string', title: 'Q', options: [] }],
    },
  });
  await chat.reply({ id: 'f2', answer: null });
  assert.deepEqual(requests.at(-1), ['native', 'form', 'f2', null]);
  assert.equal(chat.snapshot().current.turns[0].items.find((entry) => entry.id === 'f2').status, 'declined');

  event('form.created', {
    form: { id: 'f3', sessionID: 'native', title: 'Bad', fields: [{ key: 'n', type: 'number' }] },
  });
  event('form.created', { form: { id: 'f4', sessionID: 'native', title: 'Empty', fields: [] } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const bad = chat.snapshot().current.turns[0].items.find((entry) => entry.id === 'f3');
  const empty = chat.snapshot().current.turns[0].items.find((entry) => entry.id === 'f4');
  assert.equal(bad.status, 'declined');
  assert.match(bad.error, /number value/);
  assert.equal(empty.status, 'declined');
  assert.match(empty.error, /an empty form/);
  assert.ok(requests.some((args) => args[2] === 'f3' && args[3] === null));
  assert.ok(requests.some((args) => args[2] === 'f4' && args[3] === null));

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
  const model = { providerID: 'test', id: 'demo' };
  let listener;
  const adapter = {
    ...adapterStub,
    async connectEvents(fn) {
      listener = fn;
      return { close() {} };
    },
  };
  const chat = new Chat(adapter, path, dir);
  const event = (type, data, id = crypto.randomUUID()) =>
    listener({ type, id, data: { sessionID: 'native', ...data } });
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'edit a file', model, attachments: [] });
  event('session.execution.started', {});
  event('session.tool.input.started', { id: 'e1', name: 'edit' });
  event('session.tool.called', {
    id: 'e1',
    input: { filePath: 'sample.txt', oldString: 'old', newString: 'new' },
  });
  const entry = {
    file: 'sample.txt',
    status: 'modified',
    additions: 1,
    deletions: 1,
    patch: '@@ -1 +1 @@\n-old\n+new\n',
  };
  event('session.tool.success', {
    id: 'e1',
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
  event('session.text.ended', { assistantMessageID: 'a', ordinal: 0, text: 'done' });
  event('session.execution.succeeded', {});
  chat.close();

  const restored = new Chat(adapter, path, dir);
  await restored.init();
  const restoredItem = restored.snapshot().current.turns[0].items.find((tool) => tool.id === 'tool:native:e1');
  assert.deepEqual(restoredItem.fileChanges, item.fileChanges);
  restored.close();
});
