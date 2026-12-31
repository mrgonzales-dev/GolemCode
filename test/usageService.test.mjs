import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { parseRateTable } from '../src/engine/usage/pricing.mjs';
import { RATES_TTL_MS, USAGE_RATES_URL, loadUsageRates } from '../src/main/usage/rates.mjs';
import { UsageService } from '../src/main/usage/service.mjs';

const DAY_MS = 86_400_000;

test('loadUsageRates caches network responses, serves stale cache, and degrades when unavailable', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'golem-usage-rates-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'nested', 'usage-rates.json');
  let now = 1_000_000;
  let calls = 0;
  const document = {
    'openai/test-model': {
      input_cost_per_token: 0.000001,
      output_cost_per_token: 0.000002,
    },
  };
  const fetchDocument = async () => {
    calls += 1;
    return document;
  };

  const first = await loadUsageRates({ path, fetchDocument, now: () => now });
  assert.equal(USAGE_RATES_URL.endsWith('model_prices_and_context_window.json'), true);
  assert.equal(first.source, 'network');
  assert.equal(first.fetchedAt, 1_000_000);
  assert.equal(first.table.get('test-model')?.inputCostPerToken, 0.000001);
  assert.equal(calls, 1);
  const cachedFile = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(cachedFile.version, 1);
  assert.equal(cachedFile.fetchedAt, 1_000_000);

  now += 1000;
  const second = await loadUsageRates({ path, fetchDocument, now: () => now });
  assert.equal(second.source, 'cache');
  assert.equal(second.fetchedAt, 1_000_000);
  assert.equal(second.table.get('test-model')?.outputCostPerToken, 0.000002);
  assert.equal(calls, 1);

  now += RATES_TTL_MS;
  const failing = async () => {
    throw new Error('offline');
  };
  const third = await loadUsageRates({ path, fetchDocument: failing, now: () => now });
  assert.equal(third.source, 'stale');
  assert.equal(third.fetchedAt, 1_000_000);
  assert.equal(third.table.get('test-model')?.inputCostPerToken, 0.000001);

  const unavailable = await loadUsageRates({
    path: join(dir, 'missing.json'),
    fetchDocument: failing,
    now: () => now,
  });
  assert.equal(unavailable.source, 'unavailable');
  assert.equal(unavailable.fetchedAt, null);
  assert.equal(unavailable.table.size, 0);

  writeFileSync(path, '{bad json');
  now += RATES_TTL_MS;
  const fourth = await loadUsageRates({ path, fetchDocument, now: () => now });
  assert.equal(fourth.source, 'network');
  assert.equal(calls, 2);
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).version, 1);
});

test('UsageService caches scans, shares concurrent scans, refreshes, and aggregates days', async () => {
  const nowRef = { value: Date.UTC(2026, 11, 21, 12) };
  const rates = {
    table: parseRateTable({
      'opencode_go/deepseek-v4.1-flash': {
        input_cost_per_token: 0.000001,
        output_cost_per_token: 0.000002,
      },
    }),
    source: 'network',
    fetchedAt: nowRef.value,
  };
  const record = (overrides) => ({
    provider: 'opencode',
    timestampMs: nowRef.value - DAY_MS,
    model: 'deepseek-v4.1-flash',
    rateModel: 'opencode_go/deepseek-v4.1-flash',
    sessionId: 's1',
    totals: {
      uncachedInputTokens: 100,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 10,
      reasoningTokens: 0,
    },
    reportedCostUsd: null,
    dedupeKey: 'opencode:a',
    ...overrides,
  });
  let scanResult = {
    files: [
      {
        path: '/data/opencode.db',
        records: [
          record({}),
          record({
            timestampMs: nowRef.value - 20 * DAY_MS,
            dedupeKey: 'opencode:b',
            sessionId: 's2',
          }),
        ],
      },
    ],
    missing: false,
    error: false,
  };
  const scans = [];
  const scan = async (input) => {
    scans.push(input);
    return scanResult;
  };
  let loadCalls = 0;
  const loadRates = async () => {
    loadCalls += 1;
    return rates;
  };
  const service = new UsageService({
    roots: ['/data'],
    ratesPath: '/tmp/unused-rates.json',
    now: () => nowRef.value,
    timeZone: 'UTC',
    scan,
    loadRates,
    cacheTtlMs: 1000,
  });

  const week = await service.summary({ days: 7 });
  assert.equal(scans.length, 1);
  assert.deepEqual(scans[0].roots, ['/data']);
  assert.equal(scans[0].sinceMs <= nowRef.value - 91 * DAY_MS, true);
  assert.equal(week.days, 7);
  assert.equal(week.records, 1);
  assert.equal(week.missing, false);
  assert.equal(week.error, false);
  assert.equal(week.ratesSource, 'network');
  assert.equal(week.ratesFetchedAt, nowRef.value);
  assert.equal(loadCalls, 1);

  const month = await service.summary({ days: 30 });
  assert.equal(scans.length, 1);
  assert.equal(month.days, 30);
  assert.equal(month.records, 2);
  assert.equal(month.models[0].model, 'deepseek-v4.1-flash');

  await service.summary({ days: 30, refresh: true });
  assert.equal(scans.length, 2);

  scanResult = { ...scanResult, error: true };
  const partial = await service.summary({ days: 30, refresh: true });
  assert.equal(partial.error, true);
  assert.equal(partial.records, 2);

  scanResult = { ...scanResult, error: false };
  nowRef.value += 1000;
  await service.summary({ days: 30 });
  assert.equal(scans.length, 4);

  let slowScans = 0;
  let resolveScan;
  const slowService = new UsageService({
    roots: ['/data'],
    ratesPath: '/tmp/unused-rates.json',
    now: () => nowRef.value,
    timeZone: 'UTC',
    scan: () => {
      slowScans += 1;
      return new Promise((resolve) => {
        resolveScan = resolve;
      });
    },
    loadRates: async () => rates,
  });
  const first = slowService.summary({ days: 7 });
  const second = slowService.summary({ days: 30 });
  assert.equal(slowScans, 1);
  resolveScan(scanResult);
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.equal(firstResult.days, 7);
  assert.equal(secondResult.days, 30);
  assert.equal(slowScans, 1);

  const unavailableService = new UsageService({
    roots: ['/data'],
    ratesPath: '/tmp/unused-rates.json',
    now: () => nowRef.value,
    timeZone: 'UTC',
    scan: async () => scanResult,
    loadRates: async () => {
      throw new Error('rates unavailable');
    },
  });
  const withoutRates = await unavailableService.summary({ days: 30 });
  assert.equal(withoutRates.ratesSource, 'unavailable');
  assert.equal(withoutRates.ratesFetchedAt, null);
  assert.equal(withoutRates.records, 2);
});

test('UsageService caches limits, shares concurrent reads, refreshes, and degrades on failure', async () => {
  const nowRef = { value: 1_800_000_000_000 };
  const iso = new Date(nowRef.value).toISOString();
  const opencodeResult = {
    checkedAt: iso,
    windows: [
      { id: 'go_rolling', kind: 'session', label: 'Go session', usedPercent: 35, resetsAt: '2026-12-21T13:00:00Z' },
    ],
    unavailable: null,
  };
  const codexResult = {
    checkedAt: iso,
    windows: [{ id: 'primary', kind: 'session', label: 'Session', usedPercent: 10 }],
    unavailable: null,
    resetCredits: { availableCount: 1 },
  };
  const combined = {
    providers: [
      { id: 'opencode', displayName: 'OpenCode Go', ...opencodeResult },
      { id: 'codex', displayName: 'Codex', ...codexResult },
    ],
  };
  const shared = {
    roots: ['/data'],
    ratesPath: '/tmp/unused-rates.json',
    now: () => nowRef.value,
    timeZone: 'UTC',
    scan: async () => ({ files: [], missing: false, error: false }),
    loadRates: async () => ({ table: new Map(), source: 'unavailable', fetchedAt: null }),
    cacheTtlMs: 1000,
  };
  let reads = 0;
  let codexReads = 0;
  const service = new UsageService({
    ...shared,
    readLimits: async () => {
      reads += 1;
      return opencodeResult;
    },
    readCodexLimits: async () => {
      codexReads += 1;
      return codexResult;
    },
  });
  assert.deepEqual(await service.limits(), combined);
  assert.equal(reads, 1);
  assert.equal(codexReads, 1);
  await service.limits();
  assert.equal(reads, 1);
  assert.equal(codexReads, 1);
  await service.limits({ refresh: true });
  assert.equal(reads, 2);
  assert.equal(codexReads, 2);

  let slowReads = 0;
  let resolveLimits;
  const slow = new UsageService({
    ...shared,
    readLimits: () => {
      slowReads += 1;
      return new Promise((resolve) => {
        resolveLimits = resolve;
      });
    },
    readCodexLimits: async () => codexResult,
  });
  const first = slow.limits();
  const second = slow.limits();
  assert.equal(slowReads, 1);
  resolveLimits(opencodeResult);
  assert.deepEqual(await Promise.all([first, second]), [combined, combined]);

  const failing = new UsageService({
    ...shared,
    readLimits: async () => {
      throw new Error('boom');
    },
    readCodexLimits: async () => codexResult,
  });
  const unavailable = await failing.limits();
  assert.equal(unavailable.providers[0].unavailable.reason, 'probeFailed');
  assert.equal(unavailable.providers[0].unavailable.message, 'Could not read OpenCode Go limits.');
  assert.deepEqual(unavailable.providers[0].windows, []);
  assert.deepEqual(unavailable.providers[1], { id: 'codex', displayName: 'Codex', ...codexResult });

  const codexFailing = new UsageService({
    ...shared,
    readLimits: async () => opencodeResult,
    readCodexLimits: async () => {
      throw new Error('boom');
    },
  });
  const codexUnavailable = await codexFailing.limits();
  assert.deepEqual(codexUnavailable.providers[0], {
    id: 'opencode',
    displayName: 'OpenCode Go',
    ...opencodeResult,
  });
  assert.deepEqual(codexUnavailable.providers[1], {
    id: 'codex',
    displayName: 'Codex',
    checkedAt: iso,
    windows: [],
    unavailable: { reason: 'probeFailed', message: 'Could not read Codex limits.' },
  });

  const notConnected = {
    id: 'codex',
    displayName: 'Codex',
    checkedAt: iso,
    windows: [],
    unavailable: { reason: 'unsupported', message: 'Codex limits are not connected.' },
  };
  const noReader = new UsageService({ ...shared, readLimits: async () => opencodeResult });
  assert.deepEqual((await noReader.limits()).providers[1], notConnected);
  const undefinedReader = new UsageService({
    ...shared,
    readLimits: async () => opencodeResult,
    readCodexLimits: async () => undefined,
  });
  assert.deepEqual((await undefinedReader.limits()).providers[1], notConnected);
});

test('UsageService scans OpenCode and Codex history and attributes same-model usage separately', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'golem-usage-worker-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = new DatabaseSync(join(dir, 'opencode.db'));
  db.exec(`
    CREATE TABLE session_message (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      seq INTEGER NOT NULL,
      time_created INTEGER NOT NULL,
      time_updated INTEGER,
      data TEXT NOT NULL
    );
  `);
  db.prepare(
    `INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    'm1',
    's1',
    'assistant',
    1,
    1780000000000,
    1780000000000,
    JSON.stringify({
      role: 'assistant',
      model: { id: 'worker-model', providerID: 'opencode-go' },
      cost: 0,
      time: { created: 1780000000000 },
      tokens: { input: 12, output: 3, reasoning: 1, cache: { read: 1, write: 0 } },
    }),
  );
  db.close();

  const timestampMs = 1780000000000;
  const timestamp = new Date(timestampMs).toISOString();
  const codexPath = join(dir, 'rollout.jsonl');
  const rollout = [
    { type: 'session_meta', payload: { id: 's1' } },
    { type: 'turn_context', payload: { model: 'worker-model' } },
    {
      type: 'token_usage_record',
      payload: { response_id: 'response-1', usage: { input_tokens: 20, cached_input_tokens: 5, output_tokens: 8 } },
    },
  ];
  writeFileSync(codexPath, rollout.map((line) => JSON.stringify({ timestamp, ...line })).join('\n'));
  const options = {
    codexRoots: [dir],
    now: () => timestampMs,
    timeZone: 'UTC',
    loadRates: async () => ({
      table: parseRateTable({
        'worker-model': {
          input_cost_per_token: 0.001,
          cache_read_input_token_cost: 0.0001,
          output_cost_per_token: 0.002,
        },
      }),
    }),
  };

  const summary = await new UsageService({ ...options, roots: [dir] }).summary();
  assert.equal(summary.error, false);
  assert.equal(summary.missing, false);
  assert.equal(summary.records, 2);
  assert.equal(summary.sessions, 2);
  assert.equal(summary.totals.totalTokens, 45);
  assert.ok(Math.abs(summary.costUsd - 0.0516) < 1e-10);
  assert.deepEqual(
    summary.providers.map(({ provider, totalTokens }) => [provider, totalTokens]),
    [
      ['codex', 28],
      ['opencode', 17],
    ],
  );
  assert.deepEqual(
    summary.models.map(({ provider, model }) => [provider, model]),
    [
      ['codex', 'worker-model'],
      ['opencode', 'worker-model'],
    ],
  );

  const codexOnly = await new UsageService({ ...options, roots: [] }).summary();
  assert.equal(codexOnly.missing, false);
  assert.equal(codexOnly.records, 1);
  assert.equal(codexOnly.providers[0].provider, 'codex');
});
