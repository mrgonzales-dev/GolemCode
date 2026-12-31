import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import {
  initialCodexScanState,
  parseCodexLine,
  readCodexUsage,
  resolveCodexUsageDirs,
} from '../src/engine/providers/codex/usage.mjs';

const T0 = '2026-12-31T00:00:00.000Z';
const T1 = '2026-12-31T00:00:01.000Z';
const T2 = '2026-12-31T00:00:02.000Z';
const at = (offsetMs) => new Date(Date.parse(T0) + offsetMs).toISOString();

const usage = (overrides = {}) => ({
  input_tokens: 100,
  cached_input_tokens: 40,
  cache_write_input_tokens: 0,
  output_tokens: 10,
  reasoning_output_tokens: 3,
  total_tokens: 110,
  ...overrides,
});

const sumUsage = (a, b) => Object.fromEntries(Object.keys(a).map((key) => [key, a[key] + b[key]]));

const totalsOf = (u) => ({
  uncachedInputTokens: u.input_tokens - u.cached_input_tokens - u.cache_write_input_tokens,
  cachedInputTokens: u.cached_input_tokens,
  cacheCreationTokens: u.cache_write_input_tokens,
  outputTokens: u.output_tokens,
  reasoningTokens: u.reasoning_output_tokens,
});

// line builders (JSON.stringify of one rollout record each)
const meta = (payload = { id: 'sess-1' }, timestamp = T0) =>
  JSON.stringify({ type: 'session_meta', timestamp, payload });
const turn = (model, timestamp = T0) =>
  JSON.stringify({ type: 'turn_context', timestamp, payload: { model, turn_id: 'turn-1' } });
const ledger = (u, responseId, timestamp = T1) =>
  JSON.stringify({
    type: 'token_usage_record',
    timestamp,
    payload: { response_id: responseId, turn_id: 'turn-1', usage: u },
  });
const snapshot = (last, cumulative, ts = T2) =>
  JSON.stringify({
    type: 'event_msg',
    timestamp: ts,
    payload: { type: 'token_count', info: { last_token_usage: last, total_token_usage: cumulative } },
  });

const startedState = () => {
  const state = initialCodexScanState();
  parseCodexLine(meta(), state);
  parseCodexLine(turn('gpt-6.2-sol'), state);
  return state;
};

test('initialCodexScanState returns the documented fresh state', () => {
  assert.deepEqual(initialCodexScanState(), {
    model: '',
    sessionId: '',
    sawSessionMeta: false,
    lastCumulativeUsage: null,
    lastUsageSignature: null,
    sequenceStartSignature: undefined,
    latestCumulativeAtMs: undefined,
    pendingRequests: undefined,
    ledgerActive: false,
    suppressingForkCopies: false,
    forkCopyAnchorMs: 0,
  });
});

test('ledger entry followed by its token_count snapshot bills once', () => {
  const state = initialCodexScanState();
  const out = [
    ...parseCodexLine(meta(), state),
    ...parseCodexLine(turn('gpt-6.2-sol'), state),
    ...parseCodexLine(ledger(usage(), 'resp-1'), state),
    ...parseCodexLine(snapshot(usage(), usage()), state),
  ];
  assert.equal(out.length, 1);
  assert.equal(out[0].provider, 'codex');
  assert.deepEqual(out[0].totals, {
    uncachedInputTokens: 60,
    cachedInputTokens: 40,
    cacheCreationTokens: 0,
    outputTokens: 10,
    reasoningTokens: 3,
  });
  assert.equal(out[0].dedupeKey, 'codex:sess-1:resp-1');
  assert.equal(out[0].model, 'gpt-6.2-sol');
  assert.equal(out[0].reportedCostUsd, null);
  assert.equal(out[0].sessionId, 'sess-1');
  assert.equal(out[0].timestampMs, Date.parse(T1));
});

test('legacy snapshot-only stream bills by cumulative diff and skips re-emissions', () => {
  const state = startedState();
  const u1 = usage();
  const u2 = usage({
    input_tokens: 50,
    cached_input_tokens: 10,
    output_tokens: 5,
    reasoning_output_tokens: 1,
    total_tokens: 55,
  });
  const cum2 = sumUsage(u1, u2);

  const first = parseCodexLine(snapshot(u1, u1, T1), state);
  assert.equal(first.length, 1);
  assert.deepEqual(first[0].totals, totalsOf(u1));

  // identical snapshot re-emitted (same timestamp and counters): bill nothing
  assert.deepEqual(parseCodexLine(snapshot(u1, u1, T1), state), []);

  const third = parseCodexLine(snapshot(u2, cum2, T2), state);
  assert.equal(third.length, 1);
  assert.deepEqual(third[0].totals, totalsOf(u2));
});

test('restarted cumulative counters bill the request but not its exact replay', () => {
  const state = startedState();
  const u1 = usage();
  const u2 = usage({ input_tokens: 50, output_tokens: 5, total_tokens: 55 });
  const u3 = usage({
    input_tokens: 20,
    cached_input_tokens: 8,
    output_tokens: 2,
    reasoning_output_tokens: 1,
    total_tokens: 22,
  });

  // counters start at u1 in this process
  assert.equal(parseCodexLine(snapshot(u1, u1, at(1000)), state).length, 1);
  // normal cumulative growth bills the diff
  assert.equal(parseCodexLine(snapshot(u2, sumUsage(u1, u2), at(2000)), state).length, 1);
  // counters restart (new process): cumulative equals last again, bills u1
  const restarted = parseCodexLine(snapshot(u1, u1, at(3000)), state);
  assert.equal(restarted.length, 1);
  assert.deepEqual(restarted[0].totals, totalsOf(u1));
  // exact replay of that restarted event bills nothing
  assert.deepEqual(parseCodexLine(snapshot(u1, u1, at(3000)), state), []);
  // bill another request, then a late-arriving replay of the restarted event still bills nothing
  assert.equal(parseCodexLine(snapshot(u3, sumUsage(u1, u3), at(4000)), state).length, 1);
  assert.deepEqual(parseCodexLine(snapshot(u1, u1, at(3000)), state), []);
});

test('fork copies in a <1s burst are suppressed, later usage bills', () => {
  const state = initialCodexScanState();
  parseCodexLine(meta({ id: 'child-1', forked_from_id: 'parent-1' }), state);
  parseCodexLine(turn('gpt-6.2-sol'), state);

  const u1 = usage();
  const u2 = usage({ input_tokens: 50, output_tokens: 5, total_tokens: 55 });
  const u3 = usage({
    input_tokens: 20,
    cached_input_tokens: 8,
    output_tokens: 2,
    reasoning_output_tokens: 1,
    total_tokens: 22,
  });
  const u4 = usage({ input_tokens: 70, output_tokens: 7, total_tokens: 77 });

  assert.deepEqual(parseCodexLine(snapshot(u1, u1, at(100)), state), []);
  assert.deepEqual(parseCodexLine(snapshot(u2, sumUsage(u1, u2), at(200)), state), []);
  assert.deepEqual(parseCodexLine(snapshot(u3, sumUsage(sumUsage(u1, u2), u3), at(300)), state), []);

  const genuine = parseCodexLine(snapshot(u4, sumUsage(sumUsage(sumUsage(u1, u2), u3), u4), at(6300)), state);
  assert.equal(genuine.length, 1);
  assert.deepEqual(genuine[0].totals, totalsOf(u4));
});

test('records with no model yet, zero-context markers, and invalid usage are skipped', () => {
  const state = initialCodexScanState();
  parseCodexLine(meta(), state);

  // no turn_context yet: model unknown
  assert.deepEqual(parseCodexLine(ledger(usage(), 'resp-1'), state), []);
  assert.deepEqual(parseCodexLine(snapshot(usage(), usage()), state), []);

  parseCodexLine(turn('gpt-6.2-sol'), state);

  // zero-context marker bills nothing...
  const zero = usage({
    input_tokens: 0,
    cached_input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: 0,
  });
  assert.deepEqual(parseCodexLine(snapshot(zero, usage(), T1), state), []);
  // ...and does not break the next real snapshot
  assert.equal(parseCodexLine(snapshot(usage(), sumUsage(usage(), usage()), T2), state).length, 1);

  // invalid ledger usages
  const fresh = startedState();
  assert.deepEqual(parseCodexLine(ledger(usage({ cached_input_tokens: 200 })), fresh), []);
  assert.deepEqual(parseCodexLine(ledger(usage({ reasoning_output_tokens: 99 })), fresh), []);
  assert.deepEqual(parseCodexLine(ledger(usage({ total_tokens: 50 })), fresh), []);
  assert.deepEqual(parseCodexLine(ledger(usage({ input_tokens: -1 })), fresh), []);
  assert.deepEqual(parseCodexLine(ledger(usage({ output_tokens: '10' })), fresh), []);
  // invalid timestamp
  const badTs = JSON.stringify({
    type: 'token_usage_record',
    timestamp: 'not-a-date',
    payload: { response_id: 'resp-x', usage: usage() },
  });
  assert.deepEqual(parseCodexLine(badTs, fresh), []);
  // malformed JSON line
  assert.deepEqual(parseCodexLine('{nope', fresh), []);
});

test('unidentified ledger entries queue, then flush billed when an identified entry arrives', () => {
  const state = startedState();
  const u1 = usage();
  const u2 = usage({ input_tokens: 50, output_tokens: 5, total_tokens: 55 });

  // no response_id (undefined is dropped by JSON.stringify)
  assert.deepEqual(parseCodexLine(ledger(u1, undefined), state), []);

  const out = parseCodexLine(ledger(u2, 'resp-2', T2), state);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0].totals, totalsOf(u1));
  assert.equal(out[0].dedupeKey, null);
  assert.deepEqual(out[1].totals, totalsOf(u2));
  assert.equal(out[1].dedupeKey, 'codex:sess-1:resp-2');
});

test('snapshot bridging bills queued anonymous ledgers that explain the cumulative gap', () => {
  const state = startedState();
  const u0 = usage({
    input_tokens: 10,
    cached_input_tokens: 0,
    output_tokens: 1,
    reasoning_output_tokens: 0,
    total_tokens: 11,
  });
  assert.equal(parseCodexLine(snapshot(u0, u0, at(1000)), state).length, 1);

  const ua = usage({ input_tokens: 30, cached_input_tokens: 0, output_tokens: 3, total_tokens: 33 });
  const ub = usage({ input_tokens: 40, cached_input_tokens: 0, output_tokens: 4, total_tokens: 44 });
  assert.deepEqual(parseCodexLine(ledger(ua, undefined, at(2000)), state), []);
  assert.deepEqual(parseCodexLine(ledger(ub, undefined, at(3000)), state), []);

  // last == final queued ledger; cumulative gap == ua + ub
  const out = parseCodexLine(snapshot(ub, sumUsage(sumUsage(u0, ua), ub), at(4000)), state);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0].totals, totalsOf(ua));
  assert.deepEqual(out[1].totals, totalsOf(ub));
});

test('resolveCodexUsageDirs honours CODEX_HOME and defaults to ~/.codex', () => {
  const home = '/home/tester';
  assert.deepEqual(resolveCodexUsageDirs({}, home), [
    join(home, '.codex', 'sessions'),
    join(home, '.codex', 'archived_sessions'),
  ]);
  assert.deepEqual(resolveCodexUsageDirs({ CODEX_HOME: '  /tmp/codex-home  ' }, home), [
    join('/tmp/codex-home', 'sessions'),
    join('/tmp/codex-home', 'archived_sessions'),
  ]);
  assert.deepEqual(resolveCodexUsageDirs({ CODEX_HOME: '~/codex-alt' }, home), [
    join(home, 'codex-alt', 'sessions'),
    join(home, 'codex-alt', 'archived_sessions'),
  ]);
  assert.deepEqual(resolveCodexUsageDirs({ CODEX_HOME: '~' }, home), [
    join(home, 'sessions'),
    join(home, 'archived_sessions'),
  ]);
  assert.deepEqual(resolveCodexUsageDirs({ CODEX_HOME: '   ' }, home), [
    join(home, '.codex', 'sessions'),
    join(home, '.codex', 'archived_sessions'),
  ]);
  assert.deepEqual(resolveCodexUsageDirs({ CODEX_HOME: 'relative/codex' }, home), [
    resolve('relative/codex', 'sessions'),
    resolve('relative/codex', 'archived_sessions'),
  ]);
});

test('readCodexUsage walks nested rollouts, prunes by sinceMs, dedupes ledger keys across files', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'golem-codex-usage-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const sessionsDir = join(root, 'sessions');
  const archivedDir = join(root, 'archived_sessions');
  const nested = join(sessionsDir, '2026', '12', '31');
  mkdirSync(nested, { recursive: true });
  mkdirSync(archivedDir, { recursive: true });

  const sinceMs = Date.parse(T1);
  const rolloutLines = (responseId, timestamp) =>
    [meta(), turn('gpt-6.2-sol'), ledger(usage(), responseId, timestamp), snapshot(usage(), usage(), timestamp)].join(
      '\n',
    );

  // before-window ledger (filtered by timestamp) then in-window resp-1
  const beforeWindow = ledger(
    usage({ input_tokens: 5, cached_input_tokens: 0, output_tokens: 1, reasoning_output_tokens: 0, total_tokens: 6 }),
    'resp-early',
    T0,
  );
  writeFileSync(
    join(nested, 'rollout-a.jsonl'),
    [meta(), turn('gpt-6.2-sol'), beforeWindow, ledger(usage(), 'resp-1', T1), snapshot(usage(), usage(), T1)].join(
      '\n',
    ),
  );
  // archived copy of resp-1 (deduped across files) plus a unique resp-2
  writeFileSync(
    join(archivedDir, 'rollout-b.jsonl'),
    rolloutLines('resp-1', T1) + '\n' + ledger(usage(), 'resp-2', T1),
  );
  // old-mtime file: pruned by file mtime even though its records are in-window
  const oldPath = join(nested, 'rollout-old.jsonl');
  writeFileSync(oldPath, rolloutLines('resp-old', T1));
  const oldTime = new Date(sinceMs - 60_000);
  utimesSync(oldPath, oldTime, oldTime);
  // symlinked copy must be skipped
  symlinkSync(join(nested, 'rollout-a.jsonl'), join(nested, 'rollout-link.jsonl'));
  // unrelated extension ignored
  writeFileSync(join(nested, 'notes.txt'), rolloutLines('resp-txt', T1));

  const result = readCodexUsage([sessionsDir, archivedDir], sinceMs);
  assert.equal(result.error, false);
  assert.equal(result.missing, false);
  assert.deepEqual(
    result.files.map((file) => file.path),
    [join(nested, 'rollout-a.jsonl'), join(archivedDir, 'rollout-b.jsonl')],
  );
  const records = result.files.flatMap((file) => file.records);
  assert.deepEqual(records.map((record) => record.dedupeKey).sort(), ['codex:sess-1:resp-1', 'codex:sess-1:resp-2']);
  assert.ok(records.every((record) => record.provider === 'codex' && record.timestampMs >= sinceMs));
  // first file holds resp-1, archived duplicate dropped, resp-2 kept
  assert.deepEqual(
    result.files[0].records.map((record) => record.dedupeKey),
    ['codex:sess-1:resp-1'],
  );
  assert.deepEqual(
    result.files[1].records.map((record) => record.dedupeKey),
    ['codex:sess-1:resp-2'],
  );

  assert.deepEqual(readCodexUsage([join(root, 'no-sessions'), join(root, 'no-archived')], sinceMs), {
    files: [],
    missing: true,
    error: false,
  });
  assert.throws(() => readCodexUsage('not-an-array', sinceMs), TypeError);
});
