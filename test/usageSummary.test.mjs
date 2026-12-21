import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lookupRate, parseRateTable, priceUsageRecord } from '../src/engine/usage/pricing.mjs';
import { USAGE_PERIODS, normalizeUsageDays, summarizeUsage } from '../src/engine/usage/summary.mjs';

test('parseRateTable parses token rates, aliases, and bare names', () => {
  const table = parseRateTable({
    'opencode_go/deepseek-v4.1-flash': {
      input_cost_per_token: 0.000001,
      output_cost_per_token: 0.000002,
      cache_read_input_token_cost: 0.0000002,
    },
    'openai/gpt-6.1-terra': {
      input_cost_per_token: 0.00001,
      output_cost_per_token: 0.00003,
      cache_creation_input_token_cost: 0.000012,
    },
    'reseller/deepseek-v4.1-flash': {
      input_cost_per_token: 0.000009,
      output_cost_per_token: 0.000009,
    },
    'alias-model': { alias_of: 'openai/gpt-6.1-terra' },
    'broken-model': { input_cost_per_token: 0.000001 },
  });
  assert.deepEqual(lookupRate(table, 'opencode_go/deepseek-v4.1-flash'), {
    inputCostPerToken: 0.000001,
    outputCostPerToken: 0.000002,
    cacheReadCostPerToken: 0.0000002,
    cacheCreationCostPerToken: 0.000001,
  });
  // Conflicting reseller rates prevent a merged bare alias, matching T3 addBareNames.
  assert.equal(lookupRate(table, 'deepseek-v4.1-flash'), null);
  assert.equal(lookupRate(table, 'gpt-6.1-terra')?.inputCostPerToken, 0.00001);
  assert.equal(lookupRate(table, 'alias-model')?.outputCostPerToken, 0.00003);
  assert.equal(lookupRate(table, 'broken-model'), null);
});

test('priceUsageRecord honors reported, free, estimated, and unpriced records', () => {
  const rates = parseRateTable({
    'opencode_go/deepseek-v4.1-flash': {
      input_cost_per_token: 0.000001,
      output_cost_per_token: 0.000002,
      cache_read_input_token_cost: 0.0000002,
    },
  });
  const record = (overrides) => ({
    provider: 'opencode',
    timestampMs: 1,
    model: 'deepseek-v4.1-flash',
    rateModel: 'opencode_go/deepseek-v4.1-flash',
    sessionId: 's',
    totals: {
      uncachedInputTokens: 100,
      cachedInputTokens: 50,
      cacheCreationTokens: 0,
      outputTokens: 20,
      reasoningTokens: 0,
    },
    reportedCostUsd: null,
    dedupeKey: 'opencode:1',
    ...overrides,
  });
  const priced = priceUsageRecord(rates, record({}));
  // 100*1e-6 + 50*0.2e-6 + 20*2e-6 = 0.00015
  assert.equal(priced.costSource, 'modelPriced');
  assert.ok(Math.abs(priced.costUsd - 0.00015) < 1e-12);
  assert.ok(Math.abs(priced.cacheSavingsUsd - 0.00004) < 1e-12);
  assert.deepEqual(priceUsageRecord(rates, record({ reportedCostUsd: 0.5 })), {
    costUsd: 0.5,
    costSource: 'providerReported',
    cacheSavingsUsd: priced.cacheSavingsUsd,
  });
  assert.equal(priceUsageRecord(new Map(), record({ reportedCostUsd: 0 })).costSource, 'providerReported');
  assert.equal(priceUsageRecord(new Map(), record({})).costSource, 'unpriced');
});

test('summarizeUsage merges copies, filters the calendar window, and builds models/days', () => {
  const rates = parseRateTable({
    'opencode_go/deepseek-v4.1-flash': { input_cost_per_token: 0.000001, output_cost_per_token: 0.000002 },
    'openai/gpt-6.1-terra': { input_cost_per_token: 0.00001, output_cost_per_token: 0.00003 },
  });
  const now = Date.UTC(2026, 11, 21, 12);
  const rec = (overrides) => ({
    provider: 'opencode',
    timestampMs: Date.UTC(2026, 11, 21, 10),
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
  const summary = summarizeUsage(
    [
      rec({}),
      rec({
        totals: {
          uncachedInputTokens: 120,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 10,
          reasoningTokens: 0,
        },
      }),
      rec({
        timestampMs: Date.UTC(2026, 11, 20, 10),
        model: 'gpt-6.1-terra',
        rateModel: undefined,
        sessionId: 's2',
        dedupeKey: 'opencode:b',
      }),
      rec({
        timestampMs: Date.UTC(2026, 11, 19, 10),
        model: 'unknown-model',
        rateModel: undefined,
        sessionId: 's3',
        dedupeKey: 'opencode:c',
      }),
      rec({ timestampMs: Date.UTC(2026, 11, 1, 10), dedupeKey: 'opencode:old' }),
    ],
    { days: 7, now, timeZone: 'UTC', rates },
  );
  assert.equal(summary.days, 7);
  assert.equal(summary.records, 3);
  assert.equal(summary.totals.uncachedInputTokens, 120 + 100 + 100);
  assert.equal(summary.totals.totalTokens, 120 + 10 + 100 + 10 + 100 + 10);
  assert.equal(summary.sessions, 3);
  assert.equal(summary.unpricedRecords, 1);
  assert.equal(summary.unpricedTokens, 110);
  assert.equal(summary.models.find((m) => m.model === 'unknown-model').costUnknown, true);
  assert.equal(summary.models[0].model, 'deepseek-v4.1-flash');
  assert.equal(summary.daily.length, 7);
  assert.equal(summary.daily.at(-1).day, '2026-12-21');
  assert.equal(summary.daily.at(-1).totalTokens, 130);
  assert.equal(summary.cacheSavingsUsd, 0);
  assert.equal(
    summarizeUsage(
      [
        rec({
          totals: {
            uncachedInputTokens: 0,
            cachedInputTokens: 5,
            cacheCreationTokens: 0,
            outputTokens: 1,
            reasoningTokens: 0,
          },
        }),
      ],
      { days: 7, now, timeZone: 'UTC', rates: new Map() },
    ).cacheSavingsUsd,
    null,
  );
  // costShare sums to 1 when all priced; tokenShare sums to 1; zero-filled days have 0 totals
});

test('normalizeUsageDays accepts only 7/30/90 and defaults to 30', () => {
  for (const value of [7, 30, 90, '7', '90']) {
    assert.equal(USAGE_PERIODS.includes(normalizeUsageDays(value)), true);
  }
  assert.equal(normalizeUsageDays('7'), 7);
  assert.equal(normalizeUsageDays(90), 90);
  assert.equal(normalizeUsageDays(undefined), 30);
  assert.equal(normalizeUsageDays(1), 30);
  assert.equal(normalizeUsageDays(365), 30);
  assert.equal(normalizeUsageDays('nope'), 30);
});
