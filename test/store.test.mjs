import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/engine/storage/index.mjs';

async function tempDb(t) {
  const dir = await mkdtemp(join(tmpdir(), 'golem-store-'));
  const path = join(dir, 'chats.db');
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, path };
}

function addProject(store, workspaceRoot = '/w', title = 'Workspace', overrides = {}) {
  const project = {
    id: randomUUID(),
    title,
    workspaceRoot,
    created: 1,
    updated: 1,
    ...overrides,
  };
  store.saveProject(project);
  return project;
}

test('store creates schema v10, is private, and round-trips project and chat metadata', async (t) => {
  const { path } = await tempDb(t);
  let store = new Store(path);
  const one = addProject(store, '/work/one', 'One', { updated: 10 });
  const two = addProject(store, '/work/two', 'Two', { updated: 20 });
  store.saveChat({
    id: 'a',
    projectId: one.id,
    directory: one.workspaceRoot,
    title: 'Alpha',
    titleSource: 'initial',
    summary: 'The user is fixing login.',
    summaryUpdated: 350,
    updated: 200,
    session: 'ses_1',
    selection: { providerID: 'p', id: 'm', variant: 'high' },
    permission: 'supervised',
  });
  store.saveChat({
    id: 'b',
    projectId: two.id,
    directory: two.workspaceRoot,
    title: 'Beta',
    titleSource: 'bogus',
    updated: 100,
  });
  assert.throws(() => store.saveChat({ id: 'orphan', directory: '/w', title: 'O', updated: 1 }), /requires a project/);
  store.setCurrent('a');
  store.setCurrentProject(one.id);
  store.close();

  const mode = (await stat(path)).mode & 0o777;
  assert.equal(mode, 0o600);
  const raw = new DatabaseSync(path);
  assert.equal(raw.prepare('PRAGMA user_version').get().user_version,  10);
  raw.close();

  store = new Store(path);
  const loaded = store.load();
  assert.equal(loaded.currentId, 'a');
  assert.equal(loaded.currentProjectId, one.id);
  assert.deepEqual(
    loaded.projects.map((project) => [project.id, project.title, project.workspaceRoot]),
    [
      [two.id, 'Two', '/work/two'],
      [one.id, 'One', '/work/one'],
    ],
  );
  assert.deepEqual(
    loaded.records.map((record) => [record.id, record.projectId, record.directory]),
    [
      ['a', one.id, '/work/one'],
      ['b', two.id, '/work/two'],
    ],
  );
  assert.deepEqual(loaded.records[0].selection, { providerID: 'p', id: 'm', variant: 'high' });
  assert.equal(loaded.records[0].session, 'ses_1');
  assert.equal(loaded.records[0].permission, 'supervised');
  assert.equal(loaded.records[0].titleSource, 'initial');
  assert.equal(loaded.records[1].titleSource, 'manual');
  assert.equal(loaded.records[0].summary, 'The user is fixing login.');
  assert.equal(loaded.records[0].summaryUpdated, 350);
  assert.equal(loaded.records[1].summary, '');
  assert.equal(loaded.records[1].summaryUpdated, null);
  assert.equal(loaded.records[1].session, undefined);
  assert.equal(loaded.records[1].selection, undefined);
  assert.equal(loaded.records[1].permission, undefined);
  store.saveChat({ ...loaded.records[0], titleSource: 'generated' });
  store.close();

  store = new Store(path);
  assert.equal(store.load().records.find((record) => record.id === 'a').titleSource, 'generated');
  store.close();
});

test('schema v10 round-trips agent origin and omits it when unset', async (t) => {
  const { path } = await tempDb(t);
  let store = new Store(path);
  const project = addProject(store, '/w');
  store.saveChat({ id: 'root', projectId: project.id, directory: '/w', title: 'Root', updated: 1 });
  store.saveChat({
    id: 'agent-mcp',
    parentId: 'root',
    projectId: project.id,
    directory: '/w',
    title: 'Delegated',
    updated: 2,
    origin: 'mcp',
  });
  store.saveChat({
    id: 'agent-user',
    parentId: 'root',
    projectId: project.id,
    directory: '/w',
    title: 'Manual',
    updated: 3,
  });
  store.close();

  const raw = new DatabaseSync(path);
  assert.equal(raw.prepare('PRAGMA user_version').get().user_version,  10);
  raw.close();

  store = new Store(path);
  const loaded = store.load();
  assert.equal(loaded.records[0].origin, undefined);
  assert.equal(loaded.agents.find((agent) => agent.id === 'agent-mcp').origin, 'mcp');
  assert.equal(loaded.agents.find((agent) => agent.id === 'agent-user').origin, undefined);
  store.close();
});

test('deleteChat removes the chat and setCurrent/setCurrentProject clear meta', async (t) => {
  const { path } = await tempDb(t);
  const store = new Store(path);
  const project = addProject(store, '/w');
  store.saveChat({ id: 'a', projectId: project.id, directory: '/w', title: 'A', updated: 1 });
  store.saveChat({ id: 'b', projectId: project.id, directory: '/w', title: 'B', updated: 2 });
  store.setCurrent('b');
  store.setCurrentProject(project.id);
  store.deleteChat('b');
  assert.deepEqual(
    store.load().records.map((record) => record.id),
    ['a'],
  );
  store.setCurrent(null);
  store.setCurrentProject(null);
  const loaded = store.load();
  assert.equal(loaded.currentId, null);
  assert.equal(loaded.currentProjectId, null);
  store.close();
});

test('turns and items round-trip in position order and strip transient state', async (t) => {
  const { path } = await tempDb(t);
  let store = new Store(path);
  const project = addProject(store, '/w');
  store.saveChat({ id: 'a', projectId: project.id, directory: '/w', title: 'A', updated: 1 });
  const first = {
    id: 't1',
    text: 'first',
    attachments: ['notes.txt'],
    status: 'completed',
    model: 'Demo',
    created: 100,
    finished: 200,
    resumeAttempts: 2,
    items: [
      { id: 'x', kind: 'text', text: 'answer' },
      { id: 'r', kind: 'reasoning', text: 'thinking', status: 'completed', created: 110, finished: 150 },
      {
        id: 'tool:a:1',
        kind: 'tool',
        name: 'bash',
        status: 'completed',
        input: { command: 'echo hi' },
        output: 'hi\n',
      },
      { id: 'p', kind: 'permission', session: 's', name: 'shell', resources: ['rm'], save: [], status: 'completed' },
      { id: 'f', kind: 'form', session: 's', fields: [], name: 'Q', status: 'pending', replying: true },
    ],
  };
  const second = {
    id: 't2',
    text: 'second',
    attachments: [],
    status: 'stopped',
    model: 'Demo',
    created: 300,
    error: 'stopped',
  };
  store.saveTurn('a', second, 1);
  store.saveTurn('a', first, 0);
  store.saveItem('t1', { ...first.items[2], output: 'changed' }, 2);
  store.close();

  store = new Store(path);
  const loaded = store.load().records[0].turns;
  assert.deepEqual(
    loaded.map((turn) => turn.id),
    ['t1', 't2'],
  );
  assert.deepEqual(loaded[0].attachments, ['notes.txt']);
  assert.equal(loaded[0].resumeAttempts, 2);
  assert.equal(loaded[1].resumeAttempts, 0);
  assert.deepEqual(
    loaded[0].items.map((item) => item.id),
    ['x', 'r', 'tool:a:1', 'p', 'f'],
  );
  assert.equal(loaded[0].items[2].output, 'changed');
  assert.deepEqual(loaded[0].items[2].input, { command: 'echo hi' });
  assert.equal(loaded[0].items[4].replying, undefined);
  assert.equal(loaded[1].error, 'stopped');
  assert.equal('finished' in loaded[1], false);
  store.close();
});

test('turn images and media round-trip and cascade with the chat', async (t) => {
  const { path } = await tempDb(t);
  const store = new Store(path);
  const project = addProject(store, '/w');
  store.saveChat({ id: 'a', projectId: project.id, directory: '/w', title: 'A', updated: 1 });
  const image = { id: 'media-1', name: 'pic.png', mime: 'image/png', bytes: Uint8Array.of(137, 80, 78, 71) };
  store.saveTurn(
    'a',
    {
      id: 't1',
      text: 'look',
      attachments: ['pic.png'],
      images: [{ id: image.id, name: image.name, mime: image.mime }],
      status: 'completed',
      created: 1,
      items: [],
    },
    0,
    [image],
  );
  const loaded = store.load().records[0].turns[0];
  assert.deepEqual(loaded.images, [{ id: 'media-1', name: 'pic.png', mime: 'image/png' }]);
  assert.deepEqual(store.loadMedia('media-1'), image);
  assert.equal(store.loadMedia('missing'), null);
  store.saveTurn('a', { ...loaded, status: 'stopped' }, 0);
  assert.deepEqual(store.loadMedia('media-1'), image);
  store.deleteChat('a');
  assert.equal(store.loadMedia('media-1'), null);
  store.close();
});

test('saveTurn replaces items, delete cascades, and missing turn rejects saveItem', async (t) => {
  const { path } = await tempDb(t);
  const store = new Store(path);
  const project = addProject(store, '/w');
  store.saveChat({ id: 'a', projectId: project.id, directory: '/w', title: 'A', updated: 1 });
  const turn = {
    id: 't1',
    text: 'hi',
    attachments: [],
    status: 'completed',
    created: 1,
    items: [{ id: 'x', kind: 'text', text: 'a' }],
  };
  store.saveTurn('a', turn, 0);
  store.saveTurn('a', { ...turn, items: [] }, 0);
  assert.deepEqual(store.load().records[0].turns[0].items, []);
  assert.throws(() => store.saveItem('missing', { id: 'i', kind: 'text', text: 'x' }, 0));
  store.deleteChat('a');
  assert.deepEqual(store.load().records, []);
  store.close();
});

test('importLegacy imports records once, creates projects, and renames the file', async (t) => {
  const { dir, path } = await tempDb(t);
  const legacy = join(dir, 'chats.json');
  const model = { providerID: 'test', id: 'demo' };
  await writeFile(
    legacy,
    JSON.stringify({
      current: 'a',
      records: [
        {
          id: 'a',
          directory: '/w',
          title: 'Alpha',
          updated: 2,
          session: 'ses_a',
          selection: model,
          permission: 'ask',
          turns: [
            {
              id: 't1',
              text: 'hello',
              attachments: [],
              status: 'completed',
              model: 'Demo',
              created: 10,
              items: [{ id: 'x', kind: 'text', text: 'hi' }],
            },
          ],
        },
        { id: 'b', directory: '/w2', title: 'Beta', updated: 1, turns: [] },
      ],
    }),
  );
  let store = new Store(path);
  assert.equal(store.importLegacy(legacy), true);
  assert.equal(store.importLegacy(legacy), false);
  const loaded = store.load();
  assert.equal(loaded.currentId, 'a');
  assert.equal(loaded.projects.length, 2);
  assert.equal(loaded.records[0].session, 'ses_a');
  assert.equal(loaded.records[0].directory, '/w');
  assert.notEqual(loaded.records[0].projectId, loaded.records[1].projectId);
  assert.equal(loaded.projects.find((project) => project.id === loaded.records[0].projectId).workspaceRoot, '/w');
  assert.equal(loaded.currentProjectId, loaded.records[0].projectId);
  assert.deepEqual(loaded.records[0].selection, model);
  assert.equal(loaded.records[0].turns[0].items[0].text, 'hi');
  assert.equal(loaded.records[0].turns[0].resumeAttempts, 0);
  store.close();
  assert.equal(existsSync(legacy), false);
  assert.equal(JSON.parse(await readFile(legacy + '.imported', 'utf8')).current, 'a');

  store = new Store(path);
  assert.equal(store.importLegacy(legacy), false);
  assert.equal(store.load().records.length, 2);
  store.close();
});

test('importLegacy rolls back on corrupt JSON and skips when db is not empty', async (t) => {
  const { dir, path } = await tempDb(t);
  const legacy = join(dir, 'chats.json');
  await writeFile(legacy, '{ not json');
  let store = new Store(path);
  assert.throws(() => store.importLegacy(legacy));
  assert.deepEqual(store.load().records, []);
  assert.equal(existsSync(legacy), true);
  store.close();

  await writeFile(legacy, JSON.stringify({ current: null, records: [] }));
  store = new Store(path);
  const project = addProject(store, '/w');
  store.saveChat({ id: 'existing', projectId: project.id, directory: '/w', title: 'E', updated: 1 });
  assert.equal(store.importLegacy(legacy), false);
  assert.equal(existsSync(legacy), true);
  assert.equal(store.load().records.length, 1);
  store.close();
});

test('queue items round-trip with attachments and cascade with the chat', async (t) => {
  const { path } = await tempDb(t);
  let store = new Store(path);
  const project = addProject(store, '/w');
  store.saveChat({ id: 'a', projectId: project.id, directory: '/w', title: 'A', updated: 1, queueHeld: true });
  store.saveQueue({
    id: 'a',
    queue: [
      {
        id: 'q1',
        text: 'first follow-up',
        attachments: [{ name: 'note.txt', bytes: Uint8Array.of(104, 105, 255) }],
        selection: { providerID: 'test', id: 'demo', variant: 'high' },
        created: 10,
      },
      {
        id: 'q2',
        text: 'second',
        attachments: [],
        selection: { providerID: 'test', id: 'demo' },
        created: 20,
      },
    ],
  });
  store.close();
  store = new Store(path);
  const record = store.load().records[0];
  assert.equal(record.queueHeld, true);
  assert.deepEqual(
    record.queue.map((item) => [item.id, item.text]),
    [
      ['q1', 'first follow-up'],
      ['q2', 'second'],
    ],
  );
  assert.equal(record.queue[0].attachments[0].name, 'note.txt');
  assert.deepEqual([...record.queue[0].attachments[0].bytes], [104, 105, 255]);
  assert.deepEqual(record.queue[0].selection, { providerID: 'test', id: 'demo', variant: 'high' });
  store.deleteChat('a');
  assert.deepEqual(store.load().records, []);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM queued_messages').get().count, 0);
  store.close();
});

test('store keeps projects and chats in creation order when updated changes', async (t) => {
  const { path } = await tempDb(t);
  const store = new Store(path);
  const older = addProject(store, '/older', 'Older', { created: 10, updated: 500 });
  const newer = addProject(store, '/newer', 'Newer', { created: 20, updated: 20 });
  store.saveChat({
    id: 'old-chat',
    projectId: older.id,
    directory: older.workspaceRoot,
    title: 'Old',
    created: 10,
    updated: 500,
  });
  store.saveChat({
    id: 'new-chat',
    projectId: older.id,
    directory: older.workspaceRoot,
    title: 'New',
    created: 20,
    updated: 20,
  });
  assert.deepEqual(
    store.listProjects().map((project) => project.id),
    [newer.id, older.id],
  );
  assert.deepEqual(
    store.load().records.map((record) => record.id),
    ['new-chat', 'old-chat'],
  );
  store.saveChat({
    id: 'old-chat',
    projectId: older.id,
    directory: older.workspaceRoot,
    title: 'Old',
    created: 10,
    updated: 999,
  });
  store.saveProject({ ...older, updated: 999 });
  assert.deepEqual(
    store.listProjects().map((project) => project.id),
    [newer.id, older.id],
  );
  assert.deepEqual(
    store.load().records.map((record) => record.id),
    ['new-chat', 'old-chat'],
  );
  store.close();
});

test('project store supports upsert, soft delete, and active-root uniqueness', async (t) => {
  const { path } = await tempDb(t);
  const store = new Store(path);
  const first = addProject(store, '/a', 'A', { updated: 10 });
  const second = addProject(store, '/b', 'B', { updated: 20 });
  assert.deepEqual(
    store.listProjects().map((project) => project.id),
    [second.id, first.id],
  );
  store.saveProject({ ...first, title: 'A2', updated: 30 });
  assert.equal(store.getProject(first.id).title, 'A2');
  assert.deepEqual(
    store.listProjects().map((project) => project.id),
    [second.id, first.id],
  );
  assert.throws(() => addProject(store, '/b', 'Duplicate'), /UNIQUE/i);
  assert.equal(store.deleteProject(second.id, 99), true);
  assert.equal(store.deleteProject(second.id, 100), false);
  assert.equal(store.getProject(second.id), undefined);
  assert.equal(
    store.listProjects().some((project) => project.id === second.id),
    false,
  );
  const replacement = addProject(store, '/b', 'B2');
  assert.notEqual(replacement.id, second.id);
  assert.equal(
    store.listProjects().some((project) => project.id === replacement.id),
    true,
  );
  store.close();

  const reopened = new Store(path);
  assert.deepEqual(
    reopened
      .listProjects()
      .map((project) => project.id)
      .sort(),
    [first.id, replacement.id].sort(),
  );
  const raw = new DatabaseSync(path);
  assert.notEqual(raw.prepare('SELECT deleted_at FROM projects WHERE id = ?').get(second.id).deleted_at, null);
  raw.close();
  reopened.close();
});

test('opening a v1 database upgrades to v10 without losing transcript', async (t) => {
  const { path } = await tempDb(t);
  const raw = new DatabaseSync(path);
  raw.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE chats (
      id TEXT PRIMARY KEY, directory TEXT NOT NULL, title TEXT NOT NULL, updated INTEGER NOT NULL,
      session TEXT, selection TEXT, permission TEXT
    );
    CREATE TABLE turns (
      id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, text TEXT NOT NULL, attachments TEXT NOT NULL, status TEXT NOT NULL,
      model TEXT, created INTEGER NOT NULL, finished INTEGER, error TEXT
    );
    CREATE INDEX turns_chat_position ON turns(chat_id, position);
    CREATE TABLE items (
      turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE, id TEXT NOT NULL,
      position INTEGER NOT NULL, kind TEXT NOT NULL, status TEXT, text TEXT, data TEXT NOT NULL,
      PRIMARY KEY (turn_id, id)
    );
    CREATE INDEX items_turn_position ON items(turn_id, position);
    PRAGMA user_version = 1;
  `);
  raw
    .prepare('INSERT INTO chats (id, directory, title, updated, session) VALUES (?, ?, ?, ?, ?)')
    .run('old', '/w', 'Old', 5, 'ses_old');
  raw
    .prepare(
      'INSERT INTO turns (id, chat_id, position, text, attachments, status, created) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run('t1', 'old', 0, 'hello', '[]', 'completed', 1);
  raw
    .prepare('INSERT INTO items (turn_id, id, position, kind, status, text, data) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('t1', 'i1', 0, 'text', null, 'reply', JSON.stringify({ id: 'i1', kind: 'text', text: 'reply' }));
  raw.close();

  const store = new Store(path);
  const check = new DatabaseSync(path);
  assert.equal(check.prepare('PRAGMA user_version').get().user_version,  10);
  check.close();
  const loaded = store.load();
  const record = loaded.records[0];
  assert.equal(record.id, 'old');
  assert.equal(record.session, 'ses_old');
  assert.equal(record.directory, '/w');
  assert.equal(loaded.projects.length, 1);
  assert.equal(record.projectId, loaded.projects[0].id);
  assert.equal(loaded.currentProjectId, loaded.projects[0].id);
  assert.equal(record.queueHeld, false);
  assert.deepEqual(record.queue, []);
  assert.equal(record.summary, '');
  assert.equal(record.summaryUpdated, null);
  assert.equal(record.titleSource, 'manual');
  assert.equal(record.turns[0].items[0].text, 'reply');
  assert.equal(record.turns[0].resumeAttempts, 0);
  store.saveQueue({
    id: 'old',
    queue: [
      {
        id: 'q1',
        text: 'later',
        attachments: [],
        selection: { providerID: 'test', id: 'demo' },
        created: 1,
      },
    ],
  });
  assert.equal(store.load().records[0].queue[0].text, 'later');
  store.close();
});

test('opening a v2 database upgrades to v4 grouping chats into projects', async (t) => {
  const { path } = await tempDb(t);
  const raw = new DatabaseSync(path);
  raw.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE chats (
      id TEXT PRIMARY KEY, directory TEXT NOT NULL, title TEXT NOT NULL, updated INTEGER NOT NULL,
      session TEXT, selection TEXT, permission TEXT, queue_held INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE turns (
      id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, text TEXT NOT NULL, attachments TEXT NOT NULL, status TEXT NOT NULL,
      model TEXT, created INTEGER NOT NULL, finished INTEGER, error TEXT
    );
    CREATE INDEX turns_chat_position ON turns(chat_id, position);
    CREATE TABLE items (
      turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE, id TEXT NOT NULL,
      position INTEGER NOT NULL, kind TEXT NOT NULL, status TEXT, text TEXT, data TEXT NOT NULL,
      PRIMARY KEY (turn_id, id)
    );
    CREATE INDEX items_turn_position ON items(turn_id, position);
    CREATE TABLE queued_messages (
      id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, text TEXT NOT NULL, attachments TEXT NOT NULL,
      selection TEXT NOT NULL, created INTEGER NOT NULL
    );
    CREATE INDEX queued_messages_chat_position ON queued_messages(chat_id, position);
    PRAGMA user_version = 2;
  `);
  const insertChat = raw.prepare('INSERT INTO chats (id, directory, title, updated) VALUES (?, ?, ?, ?)');
  insertChat.run('c1', '/w/one', 'One A', 1);
  insertChat.run('c2', '/w/one/', 'One B', 2);
  insertChat.run('c3', '/w/two', 'Two', 3);
  raw
    .prepare(
      'INSERT INTO turns (id, chat_id, position, text, attachments, status, created) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run('t1', 'c1', 0, 'hello', '[]', 'completed', 1);
  raw
    .prepare('INSERT INTO items (turn_id, id, position, kind, status, text, data) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('t1', 'i1', 0, 'text', null, 'reply', JSON.stringify({ id: 'i1', kind: 'text', text: 'reply' }));
  raw
    .prepare(
      'INSERT INTO queued_messages (id, chat_id, position, text, attachments, selection, created) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run('q1', 'c1', 0, 'later', '[]', JSON.stringify({ providerID: 'test', id: 'demo' }), 5);
  raw.prepare("INSERT INTO meta (key, value) VALUES ('current_chat', 'c3')").run();
  raw.prepare("INSERT INTO meta (key, value) VALUES ('default_directory', '/ignored')").run();
  raw.close();

  const store = new Store(path);
  const loaded = store.load();
  assert.equal(loaded.projects.length, 2);
  const one = loaded.projects.find((project) => project.workspaceRoot === '/w/one');
  const two = loaded.projects.find((project) => project.workspaceRoot === '/w/two');
  assert.ok(one);
  assert.ok(two);
  assert.equal(one.title, 'one');
  assert.equal(two.title, 'two');
  assert.equal(loaded.records.find((record) => record.id === 'c1').projectId, one.id);
  assert.equal(loaded.records.find((record) => record.id === 'c2').projectId, one.id);
  assert.equal(loaded.records.find((record) => record.id === 'c2').directory, '/w/one');
  const c3 = loaded.records.find((record) => record.id === 'c3');
  assert.equal(c3.projectId, two.id);
  assert.equal(loaded.currentProjectId, two.id);
  const c1 = loaded.records.find((record) => record.id === 'c1');
  assert.equal(c1.turns[0].items[0].text, 'reply');
  assert.equal(c1.queue[0].text, 'later');
  assert.equal(loaded.defaultDirectory, null);
  assert.equal(store.getMeta('default_directory'), null);
  store.close();
});

test('v2 migration turns default_directory into a project when there are no chats', async (t) => {
  const { path } = await tempDb(t);
  const raw = new DatabaseSync(path);
  raw.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE chats (
      id TEXT PRIMARY KEY, directory TEXT NOT NULL, title TEXT NOT NULL, updated INTEGER NOT NULL,
      session TEXT, selection TEXT, permission TEXT, queue_held INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE turns (
      id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, text TEXT NOT NULL, attachments TEXT NOT NULL, status TEXT NOT NULL,
      model TEXT, created INTEGER NOT NULL, finished INTEGER, error TEXT
    );
    CREATE TABLE items (
      turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE, id TEXT NOT NULL,
      position INTEGER NOT NULL, kind TEXT NOT NULL, status TEXT, text TEXT, data TEXT NOT NULL,
      PRIMARY KEY (turn_id, id)
    );
    CREATE TABLE queued_messages (
      id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, text TEXT NOT NULL, attachments TEXT NOT NULL,
      selection TEXT NOT NULL, created INTEGER NOT NULL
    );
    PRAGMA user_version = 2;
  `);
  raw.prepare("INSERT INTO meta (key, value) VALUES ('default_directory', '/persisted')").run();
  raw.close();

  const store = new Store(path);
  const loaded = store.load();
  assert.equal(loaded.projects.length, 1);
  assert.equal(loaded.projects[0].workspaceRoot, '/persisted');
  assert.equal(loaded.projects[0].title, 'persisted');
  assert.equal(loaded.currentProjectId, loaded.projects[0].id);
  assert.equal(loaded.defaultDirectory, null);
  store.close();
});

test('schema v4 saves agents as child chats and cascades parent delete', async (t) => {
  const { path } = await tempDb(t);
  const store = new Store(path);
  const project = addProject(store, '/w');
  store.saveChat({
    id: 'root',
    projectId: project.id,
    directory: '/w',
    title: 'Root',
    updated: 10,
    created: 10,
  });
  store.saveChat({
    id: 'kid',
    parentId: 'root',
    projectId: project.id,
    directory: '/w',
    title: 'Inspect tests',
    updated: 20,
    created: 20,
    session: 'ses_kid',
    selection: { providerID: 'p', id: 'm' },
    permission: 'supervised',
  });
  store.saveTurn(
    'kid',
    {
      id: 'kt1',
      text: 'inspect tests',
      attachments: [],
      status: 'completed',
      created: 21,
      items: [{ id: 'ki1', kind: 'text', text: 'done' }],
    },
    0,
  );
  store.saveQueue({
    id: 'kid',
    queue: [
      {
        id: 'q1',
        text: 'follow up',
        attachments: [],
        selection: { providerID: 'p', id: 'm' },
        created: 22,
      },
    ],
  });
  store.close();

  const reopened = new Store(path);
  const loaded = reopened.load();
  assert.deepEqual(
    loaded.records.map((record) => [record.id, record.created]),
    [['root', 10]],
  );
  assert.equal(loaded.agents.length, 1);
  const kid = loaded.agents[0];
  assert.equal(kid.id, 'kid');
  assert.equal(kid.parentId, 'root');
  assert.equal(kid.created, 20);
  assert.equal(kid.session, 'ses_kid');
  assert.deepEqual(kid.selection, { providerID: 'p', id: 'm' });
  assert.equal(kid.permission, 'supervised');
  assert.equal(kid.turns[0].items[0].text, 'done');
  assert.equal(kid.queue[0].text, 'follow up');

  reopened.deleteChat('root');
  const empty = reopened.load();
  assert.deepEqual(empty.records, []);
  assert.deepEqual(empty.agents, []);
  reopened.close();

  const raw = new DatabaseSync(path);
  assert.equal(raw.prepare('SELECT COUNT(*) AS count FROM turns').get().count, 0);
  assert.equal(raw.prepare('SELECT COUNT(*) AS count FROM items').get().count, 0);
  assert.equal(raw.prepare('SELECT COUNT(*) AS count FROM queued_messages').get().count, 0);
  raw.close();
});

test('v3 database upgrades to v10 with parent, summary, image, title source, and origin columns', async (t) => {
  const { path } = await tempDb(t);
  const raw = new DatabaseSync(path);
  raw.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE projects (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_root TEXT NOT NULL,
      created INTEGER NOT NULL, updated INTEGER NOT NULL, deleted_at INTEGER
    );
    CREATE UNIQUE INDEX projects_active_root ON projects(workspace_root) WHERE deleted_at IS NULL;
    CREATE TABLE chats (
      id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
      directory TEXT NOT NULL, title TEXT NOT NULL, updated INTEGER NOT NULL,
      session TEXT, selection TEXT, permission TEXT, queue_held INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX chats_project_id ON chats(project_id);
    CREATE TABLE turns (
      id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, text TEXT NOT NULL, attachments TEXT NOT NULL, status TEXT NOT NULL,
      model TEXT, created INTEGER NOT NULL, finished INTEGER, error TEXT,
      resume_attempts INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX turns_chat_position ON turns(chat_id, position);
    CREATE TABLE items (
      turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE, id TEXT NOT NULL,
      position INTEGER NOT NULL, kind TEXT NOT NULL, status TEXT, text TEXT, data TEXT NOT NULL,
      PRIMARY KEY (turn_id, id)
    );
    CREATE INDEX items_turn_position ON items(turn_id, position);
    CREATE TABLE queued_messages (
      id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, text TEXT NOT NULL, attachments TEXT NOT NULL,
      selection TEXT NOT NULL, created INTEGER NOT NULL
    );
    CREATE INDEX queued_messages_chat_position ON queued_messages(chat_id, position);
    INSERT INTO projects (id, title, workspace_root, created, updated) VALUES ('p1', 'Work', '/w', 1, 1);
    INSERT INTO chats (id, project_id, directory, title, updated) VALUES ('c1', 'p1', '/w', 'Old', 7);
    INSERT INTO meta (key, value) VALUES ('current_chat', 'c1');
    INSERT INTO meta (key, value) VALUES ('current_project', 'p1');
    PRAGMA user_version = 3;
  `);
  raw.close();

  const store = new Store(path);
  const check = new DatabaseSync(path);
  assert.equal(check.prepare('PRAGMA user_version').get().user_version,  10);
  const columns = check
    .prepare('PRAGMA table_info(chats)')
    .all()
    .map((row) => row.name);
  assert.ok(columns.includes('parent_chat_id'));
  assert.ok(columns.includes('created'));
  assert.ok(columns.includes('summary'));
  assert.ok(columns.includes('summary_updated'));
  assert.ok(columns.includes('title_source'));
  assert.ok(columns.includes('origin'));
  check.close();
  const loaded = store.load();
  assert.equal(loaded.records.length, 1);
  assert.equal(loaded.records[0].id, 'c1');
  assert.equal(loaded.records[0].created, 7);
  assert.deepEqual(loaded.agents, []);
  store.close();
});

test('provider threads round-trip, replace stale rows, and keep session alias', async (t) => {
  const { path } = await tempDb(t);
  let store = new Store(path);
  const project = addProject(store, '/w');
  const first = {
    id: 'pt1',
    chatId: 'a',
    instanceId: 'opencode',
    driver: 'opencode',
    nativeThreadId: 'native-a',
    selection: { providerID: 'p', id: 'm' },
    permission: 'supervised',
    status: 'active',
    created: 10,
    updated: 20,
  };
  const second = {
    id: 'pt2',
    chatId: 'a',
    instanceId: 'codex',
    driver: 'codex',
    nativeThreadId: 'native-b',
    selection: { instanceId: 'codex', providerID: 'codex', id: 'gpt-6' },
    permission: 'full-access',
    status: 'idle',
    created: 30,
    updated: 40,
  };
  store.saveChat({
    id: 'a',
    projectId: project.id,
    directory: '/w',
    title: 'A',
    updated: 40,
    session: 'native-b',
    providerThreads: [first, second],
    activeProviderThreadId: 'pt2',
  });
  store.close();

  store = new Store(path);
  const record = store.load().records[0];
  assert.equal(record.session, 'native-b');
  assert.equal(record.activeProviderThreadId, 'pt2');
  assert.deepEqual(record.providerThreads, [first, second]);
  store.saveChat({ ...record, providerThreads: [second], activeProviderThreadId: 'pt2' });
  store.close();

  store = new Store(path);
  assert.deepEqual(store.load().records[0].providerThreads, [second]);
  const raw = new DatabaseSync(path);
  assert.equal(raw.prepare('SELECT COUNT(*) AS count FROM provider_threads WHERE chat_id = ?').get('a').count, 1);
  raw.close();
  store.saveChat({ ...store.load().records[0], providerThreads: [], activeProviderThreadId: null, session: null });
  store.close();

  store = new Store(path);
  const empty = store.load().records[0];
  assert.deepEqual(empty.providerThreads, []);
  assert.equal(empty.activeProviderThreadId, undefined);
  store.close();
});

test('turn providerThreadId round-trips when set and is omitted when unset', async (t) => {
  const { path } = await tempDb(t);
  let store = new Store(path);
  const project = addProject(store, '/w');
  store.saveChat({ id: 'a', projectId: project.id, directory: '/w', title: 'A', updated: 1 });
  store.saveTurn(
    'a',
    {
      id: 't1',
      text: 'first',
      attachments: [],
      status: 'completed',
      created: 10,
      providerThreadId: 'pt1',
      items: [],
    },
    0,
  );
  store.saveTurn('a', { id: 't2', text: 'second', attachments: [], status: 'completed', created: 20, items: [] }, 1);
  store.close();

  store = new Store(path);
  const [first, second] = store.load().records[0].turns;
  assert.equal(first.providerThreadId, 'pt1');
  assert.equal('providerThreadId' in second, false);
  store.close();
});

test('v8 database upgrades to v10 and backfills provider threads for sessions', async (t) => {
  const { path } = await tempDb(t);
  const raw = new DatabaseSync(path);
  raw.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE projects (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_root TEXT NOT NULL,
      created INTEGER NOT NULL, updated INTEGER NOT NULL, deleted_at INTEGER
    );
    CREATE UNIQUE INDEX projects_active_root ON projects(workspace_root) WHERE deleted_at IS NULL;
    CREATE TABLE chats (
      id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
      directory TEXT NOT NULL, title TEXT NOT NULL, updated INTEGER NOT NULL,
      session TEXT, selection TEXT, permission TEXT, queue_held INTEGER NOT NULL DEFAULT 0,
      parent_chat_id TEXT REFERENCES chats(id) ON DELETE CASCADE, created INTEGER NOT NULL DEFAULT 0,
      summary TEXT, summary_updated INTEGER, title_source TEXT NOT NULL DEFAULT 'manual', origin TEXT
    );
    CREATE INDEX chats_project_id ON chats(project_id);
    CREATE INDEX chats_parent_chat_id ON chats(parent_chat_id);
    CREATE TABLE turns (
      id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, text TEXT NOT NULL, attachments TEXT NOT NULL, status TEXT NOT NULL,
      model TEXT, created INTEGER NOT NULL, finished INTEGER, error TEXT,
      resume_attempts INTEGER NOT NULL DEFAULT 0, images TEXT
    );
    CREATE INDEX turns_chat_position ON turns(chat_id, position);
    CREATE TABLE items (
      turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE, id TEXT NOT NULL,
      position INTEGER NOT NULL, kind TEXT NOT NULL, status TEXT, text TEXT, data TEXT NOT NULL,
      PRIMARY KEY (turn_id, id)
    );
    CREATE INDEX items_turn_position ON items(turn_id, position);
    CREATE TABLE queued_messages (
      id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, text TEXT NOT NULL, attachments TEXT NOT NULL,
      selection TEXT NOT NULL, created INTEGER NOT NULL
    );
    CREATE INDEX queued_messages_chat_position ON queued_messages(chat_id, position);
    CREATE TABLE media (
      id TEXT PRIMARY KEY, turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
      name TEXT NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL
    );
    INSERT INTO projects (id, title, workspace_root, created, updated) VALUES ('p1', 'Work', '/w', 1, 1);
    INSERT INTO chats (id, project_id, directory, title, updated, created, session, selection, permission)
      VALUES ('c1', 'p1', '/w', 'Old', 9, 5, 'ses_old', '{"providerID":"p","id":"m","variant":"high"}', 'ask');
    INSERT INTO chats (id, project_id, directory, title, updated, created)
      VALUES ('c2', 'p1', '/w', 'Fresh', 10, 6);
    INSERT INTO meta (key, value) VALUES ('current_chat', 'c2');
    INSERT INTO meta (key, value) VALUES ('current_project', 'p1');
    PRAGMA user_version = 8;
  `);
  raw.close();

  const store = new Store(path);
  const check = new DatabaseSync(path);
  assert.equal(check.prepare('PRAGMA user_version').get().user_version,  10);
  const columns = check
    .prepare('PRAGMA table_info(chats)')
    .all()
    .map((row) => row.name);
  assert.ok(columns.includes('active_provider_thread_id'));
  const turnColumns = check
    .prepare('PRAGMA table_info(turns)')
    .all()
    .map((row) => row.name);
  assert.ok(turnColumns.includes('provider_thread_id'));
  assert.equal(check.prepare('SELECT COUNT(*) AS count FROM provider_threads').get().count, 1);
  check.close();

  const loaded = store.load();
  const withSession = loaded.records.find((record) => record.id === 'c1');
  const fresh = loaded.records.find((record) => record.id === 'c2');
  assert.equal(withSession.session, 'ses_old');
  assert.equal(withSession.providerThreads.length, 1);
  const thread = withSession.providerThreads[0];
  assert.equal(thread.chatId, 'c1');
  assert.equal(thread.instanceId, 'opencode');
  assert.equal(thread.driver, 'opencode');
  assert.equal(thread.nativeThreadId, 'ses_old');
  assert.deepEqual(thread.selection, { providerID: 'p', id: 'm', variant: 'high' });
  assert.equal(thread.permission, 'ask');
  assert.equal(thread.status, 'idle');
  assert.equal(thread.created, 5);
  assert.equal(thread.updated, 9);
  assert.equal(withSession.activeProviderThreadId, thread.id);
  assert.deepEqual(fresh.providerThreads, []);
  assert.equal(fresh.activeProviderThreadId, undefined);
  store.close();
});
