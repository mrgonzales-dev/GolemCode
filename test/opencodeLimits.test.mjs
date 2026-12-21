import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { OPENCODE_GO_USAGE_URL, readOpenCodeGoUsageLimits } from '../src/engine/providers/opencode/limits.mjs';

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const usageBody = (rolling = 10, weekly = 20, monthly = 30) => ({
  usage: {
    rolling: { percent: rolling, resetsAt: '2026-12-21T13:00:00Z' },
    weekly: { percent: weekly, resetsAt: '2026-12-25T00:00:00Z' },
    monthly: { percent: monthly, resetsAt: '2027-01-01T00:00:00Z' },
  },
});

const inlineAuth = (key = 'test-key') => JSON.stringify({ 'opencode-go': { type: 'api', key } });

function credentialDb(dir, { key = 'stored-key', server = 'https://opencode.ai/console/' } = {}) {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'opencode.db'));
  db.exec(`
    CREATE TABLE credential (
      id TEXT PRIMARY KEY,
      integration_id TEXT,
      label TEXT NOT NULL,
      value TEXT NOT NULL,
      connector_id TEXT,
      method_id TEXT,
      active INTEGER,
      time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL
    );
  `);
  db.prepare(
    `INSERT INTO credential (id, integration_id, label, value, active, time_created, time_updated)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run('cred_1', 'opencode-go', 'OpenCode Go', JSON.stringify({ type: 'key', key, metadata: { server } }), 1, 1, 1);
  db.close();
}

test('readOpenCodeGoUsageLimits uses inline auth, calls the usage endpoint, and clamps windows', async () => {
  const calls = [];
  const now = Date.UTC(2026, 11, 21, 12);
  const result = await readOpenCodeGoUsageLimits({
    env: { OPENCODE_AUTH_CONTENT: inlineAuth(' test-key ') },
    home: '/nonexistent-golem-home',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return json(usageBody(120, 35, -4));
    },
    now: () => now,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, OPENCODE_GO_USAGE_URL);
  assert.equal(calls[0].url, 'https://opencode.ai/zen/go/v1/usage');
  assert.equal(calls[0].init.headers.authorization, 'Bearer test-key');
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  assert.equal(result.checkedAt, new Date(now).toISOString());
  assert.equal(result.unavailable, null);
  assert.deepEqual(result.windows, [
    {
      id: 'go_rolling',
      kind: 'session',
      label: 'Go session',
      windowDurationMins: 300,
      usedPercent: 100,
      resetsAt: '2026-12-21T13:00:00.000Z',
    },
    {
      id: 'go_weekly',
      kind: 'weekly',
      label: 'Go weekly',
      windowDurationMins: 10080,
      usedPercent: 35,
      resetsAt: '2026-12-25T00:00:00.000Z',
    },
    {
      id: 'go_monthly',
      kind: 'monthly',
      label: 'Go monthly',
      usedPercent: 0,
      resetsAt: '2027-01-01T00:00:00.000Z',
    },
  ]);
});

test('readOpenCodeGoUsageLimits reads stored credentials, falls back across keys, and ignores external servers', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'golem-limits-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  credentialDb(dir);
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({ 'opencode-go': { type: 'api', key: 'auth-key' } }));
  const authorizations = [];
  const result = await readOpenCodeGoUsageLimits({
    env: { OPENCODE_DATA_DIR: dir },
    home: dir,
    fetchImpl: async (_url, init) => {
      authorizations.push(init.headers.authorization);
      if (init.headers.authorization === 'Bearer stored-key') return json({ error: 'expired' }, 401);
      return json(usageBody(10, 20, 30));
    },
    now: () => Date.UTC(2026, 11, 21, 12),
  });
  assert.deepEqual(authorizations, ['Bearer stored-key', 'Bearer auth-key']);
  assert.equal(result.unavailable, null);
  assert.equal(result.windows[0].usedPercent, 10);

  const external = mkdtempSync(join(tmpdir(), 'golem-limits-external-'));
  t.after(() => rmSync(external, { recursive: true, force: true }));
  credentialDb(external, { server: 'https://other.example/console' });
  let called = false;
  const unsupported = await readOpenCodeGoUsageLimits({
    env: { OPENCODE_DATA_DIR: external },
    home: external,
    fetchImpl: async () => {
      called = true;
      return json(usageBody());
    },
  });
  assert.equal(called, false);
  assert.deepEqual(unsupported.unavailable, { reason: 'unsupported' });
  assert.deepEqual(unsupported.windows, []);
});

test('readOpenCodeGoUsageLimits reports unsupported, HTTP, response, timeout, and credential errors', async (t) => {
  const env = { OPENCODE_AUTH_CONTENT: inlineAuth() };
  const now = () => Date.UTC(2026, 11, 21, 12);
  const run = (fetchImpl, overrides = {}) => readOpenCodeGoUsageLimits({ env, now, fetchImpl, ...overrides });

  const forbidden = await run(async () => json({}, 403));
  assert.deepEqual(forbidden.unavailable, { reason: 'unsupported' });

  const serverError = await run(async () => json({}, 500));
  assert.equal(serverError.unavailable.reason, 'probeFailed');
  assert.equal(serverError.unavailable.message, 'OpenCode Go usage request failed (HTTP 500).');

  const unauthorized = await run(async () => json({}, 401));
  assert.equal(
    unauthorized.unavailable.message,
    'OpenCode Go usage request failed (HTTP 401). Check the OpenCode Go API key.',
  );

  const invalidBody = await run(async () => json({}));
  assert.equal(invalidBody.unavailable.message, 'GolemCode could not read the OpenCode Go usage response.');

  const timeout = await run(async () => {
    throw Object.assign(new Error('slow'), { name: 'TimeoutError' });
  });
  assert.equal(timeout.unavailable.message, 'The OpenCode Go usage check timed out after 5 seconds.');

  const network = await run(async () => {
    throw new TypeError('fetch failed');
  });
  assert.equal(network.unavailable.message, 'Could not reach OpenCode Go to read usage.');

  const badInline = await run(async () => json(usageBody()), {
    env: { OPENCODE_AUTH_CONTENT: '{bad' },
  });
  assert.equal(badInline.unavailable.message, 'Could not read OpenCode credentials (OPENCODE_AUTH_CONTENT).');

  const dir = mkdtempSync(join(tmpdir(), 'golem-limits-auth-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'auth.json'), '{bad');
  const badFile = await run(async () => json(usageBody()), {
    env: { OPENCODE_DATA_DIR: dir },
    home: dir,
  });
  assert.equal(badFile.unavailable.message, 'Could not read OpenCode credentials (auth.json).');

  const empty = mkdtempSync(join(tmpdir(), 'golem-limits-empty-'));
  t.after(() => rmSync(empty, { recursive: true, force: true }));
  let called = false;
  const noKeys = await run(
    async () => {
      called = true;
      return json(usageBody());
    },
    { env: { OPENCODE_DATA_DIR: empty }, home: empty },
  );
  assert.equal(called, false);
  assert.deepEqual(noKeys.unavailable, { reason: 'unsupported' });
});
