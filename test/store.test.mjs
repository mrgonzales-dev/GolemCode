import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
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
