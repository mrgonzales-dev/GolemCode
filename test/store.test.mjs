import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../desktop/store.mjs';

async function tempDb(t) {
  const dir = await mkdtemp(join(tmpdir(), 'golem-store-'));
  const path = join(dir, 'chats.db');
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, path };
}

test('store creates schema v1, is private, and round-trips chat metadata', async (t) => {
  const { path } = await tempDb(t);
  let store = new Store(path);
  store.saveChat({
    id: 'a',
    directory: '/work/one',
    title: 'Alpha',
    updated: 200,
    session: 'ses_1',
    selection: { providerID: 'p', id: 'm', variant: 'high' },
    permission: 'supervised',
  });
  store.saveChat({ id: 'b', directory: '/work/two', title: 'Beta', updated: 100 });
  store.setCurrent('a');
  store.close();

  const mode = (await stat(path)).mode & 0o777;
  assert.equal(mode, 0o600);
  const raw = new DatabaseSync(path);
  assert.equal(raw.prepare('PRAGMA user_version').get().user_version, 1);
  raw.close();

  store = new Store(path);
  const loaded = store.load();
  assert.equal(loaded.currentId, 'a');
  assert.deepEqual(
    loaded.records.map((record) => record.id),
    ['a', 'b'],
  );
  assert.deepEqual(loaded.records[0].selection, { providerID: 'p', id: 'm', variant: 'high' });
  assert.equal(loaded.records[0].session, 'ses_1');
  assert.equal(loaded.records[0].permission, 'supervised');
  assert.equal(loaded.records[1].session, undefined);
  assert.equal(loaded.records[1].selection, undefined);
  assert.equal(loaded.records[1].permission, undefined);
  store.close();
});

test('deleteChat removes the chat and setCurrent(null) clears meta', async (t) => {
  const { path } = await tempDb(t);
  const store = new Store(path);
  store.saveChat({ id: 'a', directory: '/w', title: 'A', updated: 1 });
  store.saveChat({ id: 'b', directory: '/w', title: 'B', updated: 2 });
  store.setCurrent('b');
  store.deleteChat('b');
  assert.deepEqual(
    store.load().records.map((record) => record.id),
    ['a'],
  );
  store.setCurrent(null);
  assert.equal(store.load().currentId, null);
  store.close();
});

test('turns and items round-trip in position order and strip transient state', async (t) => {
  const { path } = await tempDb(t);
  let store = new Store(path);
  store.saveChat({ id: 'a', directory: '/w', title: 'A', updated: 1 });
  const first = {
    id: 't1',
    text: 'first',
    attachments: ['notes.txt'],
    status: 'completed',
    model: 'Demo',
    created: 100,
    finished: 200,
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

test('saveTurn replaces items, delete cascades, and missing turn rejects saveItem', async (t) => {
  const { path } = await tempDb(t);
  const store = new Store(path);
  store.saveChat({ id: 'a', directory: '/w', title: 'A', updated: 1 });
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

test('importLegacy imports records once and renames the file', async (t) => {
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
      ],
    }),
  );
  let store = new Store(path);
  assert.equal(store.importLegacy(legacy), true);
  assert.equal(store.importLegacy(legacy), false);
  const loaded = store.load();
  assert.equal(loaded.currentId, 'a');
  assert.equal(loaded.records[0].session, 'ses_a');
  assert.deepEqual(loaded.records[0].selection, model);
  assert.equal(loaded.records[0].turns[0].items[0].text, 'hi');
  store.close();
  assert.equal(existsSync(legacy), false);
  assert.equal(JSON.parse(await readFile(legacy + '.imported', 'utf8')).current, 'a');

  store = new Store(path);
  assert.equal(store.importLegacy(legacy), false);
  assert.equal(store.load().records.length, 1);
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
  store.saveChat({ id: 'existing', directory: '/w', title: 'E', updated: 1 });
  assert.equal(store.importLegacy(legacy), false);
  assert.equal(existsSync(legacy), true);
  assert.equal(store.load().records.length, 1);
  store.close();
});
