import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import {
  parseOpenCodeMessage,
  readOpenCodeUsage,
  resolveOpenCodeDataDirs,
} from '../src/engine/providers/opencode/usage.mjs';

const realpathOrResolve = (value) => (existsSync(value) ? realpathSync(value) : resolve(value));

const assistantData = (overrides = {}) => ({
  role: 'assistant',
  model: { id: 'm', providerID: 'opencode-go' },
  cost: 0,
  tokens: { input: 10, output: 5, reasoning: 1, cache: { read: 2, write: 0 } },
  time: { created: 1780000000000, completed: 1780000000500 },
  ...overrides,
});

function createUsageDb(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY,
      fork_session_id TEXT,
      fork_boundary TEXT,
      time_created INTEGER
    );
    CREATE TABLE session_message (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      seq INTEGER NOT NULL,
      time_created INTEGER NOT NULL,
      time_updated INTEGER,
      data TEXT NOT NULL
    );
    CREATE TABLE message (
      id TEXT,
      session_id TEXT,
      data TEXT NOT NULL
    );
  `);
  return db;
}

test('parseOpenCodeMessage normalizes usage, free costs, rate models, and rejects invalid rows', () => {
  const base = {
    id: 'm1',
    sessionID: 's1',
    role: 'assistant',
    modelID: 'claude-sonnet-4-5',
    time: { created: 1780000000000 },
    cost: 0.25,
    tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 30, write: 10 } },
  };
  const parsed = parseOpenCodeMessage(JSON.stringify(base));
  assert.equal(parsed.provider, 'opencode');
  assert.equal(parsed.timestampMs, 1780000000000);
  assert.equal(parsed.model, 'claude-sonnet-4-5');
  assert.equal(parsed.sessionId, 's1');
  assert.deepEqual(parsed.totals, {
    uncachedInputTokens: 100,
    cachedInputTokens: 30,
    cacheCreationTokens: 10,
    outputTokens: 25,
    reasoningTokens: 5,
  });
  assert.equal(parsed.reportedCostUsd, 0.25);
  assert.equal(parsed.dedupeKey, 'opencode:m1');

  const go = parseOpenCodeMessage(
    JSON.stringify({ ...base, cost: 0, model: { id: 'deepseek-v4.1-flash', providerID: 'opencode-go' } }),
  );
  assert.equal(go.model, 'deepseek-v4.1-flash');
  assert.equal(go.rateModel, 'opencode_go/deepseek-v4.1-flash');
  assert.equal(go.reportedCostUsd, null);

  const freeGateway = parseOpenCodeMessage(
    JSON.stringify({ ...base, cost: 0, model: { id: 'big-pickle', providerID: 'opencode' } }),
  );
  assert.equal(freeGateway.reportedCostUsd, 0);
  const freeSuffix = parseOpenCodeMessage(
    JSON.stringify({ ...base, cost: 0, model: { id: 'glm-5.3-flash-free', providerID: 'opencode' } }),
  );
  assert.equal(freeSuffix.reportedCostUsd, 0);

  assert.equal(parseOpenCodeMessage(JSON.stringify({ ...base, role: 'user' })), null);
  assert.equal(parseOpenCodeMessage('{bad json'), null);
  assert.equal(
    parseOpenCodeMessage(
      JSON.stringify({ ...base, cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: {} } }),
    ),
    null,
  );
  assert.equal(parseOpenCodeMessage(JSON.stringify({ ...base, modelID: undefined, time: {} })), null);
});

test('resolveOpenCodeDataDirs honors OPENCODE_DATA_DIR, XDG_DATA_HOME, and home fallback', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'golem-usage-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  assert.deepEqual(
    resolveOpenCodeDataDirs({ OPENCODE_DATA_DIR: '/tmp/a, /tmp/b,/tmp/a' }, home).map(realpathOrResolve),
    ['/tmp/a', '/tmp/b'].map(realpathOrResolve),
  );
  assert.deepEqual(
    resolveOpenCodeDataDirs({ XDG_DATA_HOME: '/tmp/data' }, home).map(realpathOrResolve),
    ['/tmp/data/opencode'].map(realpathOrResolve),
  );
  assert.deepEqual(
    resolveOpenCodeDataDirs({ XDG_DATA_HOME: 'relative' }, home).map(realpathOrResolve),
    [join(home, '.local', 'share', 'opencode')].map(realpathOrResolve),
  );
  assert.deepEqual(
    resolveOpenCodeDataDirs({ OPENCODE_DATA_DIR: '~/custom' }, home).map(realpathOrResolve),
    [join(home, 'custom')].map(realpathOrResolve),
  );
  assert.deepEqual(
    resolveOpenCodeDataDirs({}, home).map(realpathOrResolve),
    [join(home, '.local', 'share', 'opencode')].map(realpathOrResolve),
  );
});

test('readOpenCodeUsage reads current + legacy records once within the window and tolerates bad files', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'golem-usage-reader-'));
  const emptyDir = join(dir, 'empty');
  mkdirSync(emptyDir);
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const db = createUsageDb(join(dir, 'opencode.db'));
  const insertSessionMessage = db.prepare(
    `INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  insertSessionMessage.run(
    'm1',
    's1',
    'assistant',
    1,
    1780000000000,
    1780000000000,
    JSON.stringify(assistantData()),
  );
  insertSessionMessage.run(
    'm0',
    's1',
    'assistant',
    0,
    1770000000000,
    1770000000000,
    JSON.stringify(assistantData({ time: { created: 1770000000000 } })),
  );
  insertSessionMessage.run(
    'cmp1',
    's1',
    'compaction',
    2,
    1780000002000,
    1780000002000,
    JSON.stringify(
      assistantData({
        model: { id: 'm2', providerID: 'opencode' },
        cost: 0.5,
        tokens: { input: 20, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: 1780000002000 },
      }),
    ),
  );
  db.prepare('INSERT INTO message (id, session_id, data) VALUES (?, ?, ?)').run(
    'old1',
    's2',
    JSON.stringify({
      role: 'assistant',
      modelID: 'legacy-model',
      providerID: 'opencode',
      time: { created: 1780000001000 },
      cost: 0,
      tokens: { input: 7, output: 1, reasoning: 0, cache: { read: 1, write: 0 } },
    }),
  );
  db.close();

  const legacyDir = join(dir, 'storage', 'message');
  mkdirSync(join(legacyDir, 's1'), { recursive: true });
  mkdirSync(join(legacyDir, 's2'), { recursive: true });
  writeFileSync(join(legacyDir, 's1', 'm1.json'), JSON.stringify({ ...assistantData(), id: 'm1' }));
  writeFileSync(
    join(legacyDir, 's2', 'old2.json'),
    JSON.stringify({
      role: 'assistant',
      modelID: 'legacy-json',
      time: { created: 1780000003000 },
      tokens: { input: 5, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
    }),
  );
  writeFileSync(join(dir, 'opencode-bad.db'), 'not a sqlite database');

  const result = readOpenCodeUsage([dir, emptyDir], 1775000000000);
  const records = result.files.flatMap((file) => file.records);
  assert.deepEqual(
    records.map((record) => record.dedupeKey).sort(),
    ['opencode:cmp1', 'opencode:m1', 'opencode:old1', 'opencode:old2'],
  );
  assert.equal(result.missing, false);
  assert.equal(result.error, true);

  assert.deepEqual(readOpenCodeUsage([emptyDir], 0), { files: [], missing: true, error: false });
});

test('readOpenCodeUsage counts forked session copies once', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'golem-usage-fork-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = createUsageDb(join(dir, 'opencode.db'));
  const insertSession = db.prepare(
    'INSERT INTO session_v2 (id, fork_session_id, fork_boundary, time_created) VALUES (?, ?, ?, ?)',
  );
  insertSession.run('p', null, null, 1779999999000);
  insertSession.run(
    'c',
    'p',
    JSON.stringify({ type: 'through', messageID: 'pm1', seq: 1 }),
    1780000000500,
  );
  const insertMessage = db.prepare(
    `INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)
     VALUES (?, ?, 'assistant', ?, ?, ?, ?)`,
  );
  const message = (sessionId, id, seq, input, created) =>
    insertMessage.run(
      id,
      sessionId,
      seq,
      created,
      created,
      JSON.stringify(
        assistantData({
          model: { id: 'm', providerID: 'opencode-go' },
          tokens: { input, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created },
        }),
      ),
    );
  message('p', 'pm1', 1, 100, 1780000000000);
  message('p', 'pm2', 2, 200, 1780000000100);
  message('c', 'cm1', 1, 100, 1780000000000);
  message('c', 'cm2', 2, 300, 1780000000600);
  db.close();

  const result = readOpenCodeUsage([dir], 0);
  assert.equal(result.error, false);
  const records = result.files.flatMap((file) => file.records);
  assert.equal(records.length, 3);
  assert.equal(
    records.reduce((sum, record) => sum + record.totals.uncachedInputTokens, 0),
    600,
  );
});
