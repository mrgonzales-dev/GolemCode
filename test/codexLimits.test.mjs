import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  codexRateLimitsToLimits,
  codexRateLimitsToResetCredits,
  codexRateLimitsToWindows,
} from '../src/engine/providers/codex/limits.mjs';

test('codexRateLimitsToLimits maps paid primary/secondary with 5h/weekly fallbacks', () => {
  const result = codexRateLimitsToLimits({
    checkedAt: '2026-12-31T00:00:00.000Z',
    snapshot: {
      planType: 'plus',
      limitId: 'codex',
      primary: { usedPercent: 35, resetsAt: 1767225600, windowDurationMins: 300 },
      secondary: { usedPercent: 80, resetsAt: 1767820000 },
    },
  });
  assert.deepEqual(result.windows, [
    {
      id: 'primary',
      kind: 'session',
      label: 'Session',
      usedPercent: 35,
      windowDurationMins: 300,
      resetsAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'secondary',
      kind: 'weekly',
      label: 'Weekly',
      usedPercent: 80,
      windowDurationMins: 10080,
      resetsAt: new Date(1767820000 * 1000).toISOString(),
    },
  ]);
  assert.equal(result.unavailable, null);
  assert.equal('resetCredits' in result, false);
});

test('free/go planType makes the primary fallback monthly', () => {
  for (const planType of ['free', 'go']) {
    const windows = codexRateLimitsToWindows({
      planType,
      primary: { usedPercent: 10 },
      secondary: { usedPercent: 20 },
    });
    assert.equal(windows[0].kind, 'monthly');
    assert.equal(windows[0].label, 'Monthly');
    assert.equal(windows[0].windowDurationMins, 43200);
    assert.equal(windows[1].kind, 'weekly');
    assert.equal(windows[1].windowDurationMins, 10080);
  }
});

test('explicit windowDurationMins overrides the kind (10080 primary -> weekly)', () => {
  const windows = codexRateLimitsToWindows({
    planType: 'plus',
    primary: { usedPercent: 10, windowDurationMins: 10080 },
  });
  assert.equal(windows[0].kind, 'weekly');
  assert.equal(windows[0].label, 'Weekly');
  assert.equal(windows[0].windowDurationMins, 10080);
});

test('non-codex limitId snapshot yields no windows; rateLimitsByLimitId.codex is preferred', () => {
  assert.deepEqual(
    codexRateLimitsToWindows({ limitId: 'gpt-5-codex', primary: { usedPercent: 10 } }),
    [],
  );
  const result = codexRateLimitsToLimits({
    checkedAt: '2026-12-31T00:00:00.000Z',
    snapshot: { limitId: 'codex', primary: { usedPercent: 99 } },
    rateLimitsByLimitId: {
      codex: { limitId: 'codex', primary: { usedPercent: 15, windowDurationMins: 300 } },
      other: { limitId: 'other', primary: { usedPercent: 50 } },
    },
  });
  assert.deepEqual(
    result.windows.map((window) => [window.id, window.usedPercent]),
    [['primary', 15]],
  );
});

test('individualLimit appends a Monthly credit limit window without windowDurationMins', () => {
  const windows = codexRateLimitsToWindows({
    planType: 'plus',
    primary: { usedPercent: 10, windowDurationMins: 300 },
    individualLimit: { remainingPercent: 25, resetsAt: 1767225600 },
  });
  assert.deepEqual(windows[1], {
    id: 'individual',
    kind: 'monthly',
    label: 'Monthly credit limit',
    usedPercent: 75,
    resetsAt: '2026-01-01T00:00:00.000Z',
  });
  assert.equal('windowDurationMins' in windows[1], false);
});

test('usedPercent is clamped and invalid windows are skipped', () => {
  const windows = codexRateLimitsToWindows({
    planType: 'plus',
    primary: { usedPercent: 140, resetsAt: 0 },
    secondary: { usedPercent: -5, resetsAt: null },
  });
  assert.equal(windows[0].usedPercent, 100);
  assert.equal('resetsAt' in windows[0], false);
  assert.equal(windows[1].usedPercent, 0);
  assert.equal('resetsAt' in windows[1], false);

  assert.deepEqual(codexRateLimitsToWindows({ primary: { usedPercent: 'x' } }), []);
  assert.deepEqual(codexRateLimitsToWindows(null), []);
  assert.deepEqual(codexRateLimitsToWindows({}), []);
});

test('no usable windows -> unsupported unavailable with the pinned message', () => {
  const result = codexRateLimitsToLimits({
    checkedAt: '2026-12-31T00:00:00.000Z',
    snapshot: { planType: 'plus' },
  });
  assert.deepEqual(result.windows, []);
  assert.deepEqual(result.unavailable, {
    reason: 'unsupported',
    message: 'Codex did not report any usage windows for this account.',
  });
});

test('reset credits count available credits and expose the next expiry', () => {
  const result = codexRateLimitsToLimits({
    checkedAt: '2026-12-31T00:00:00.000Z',
    snapshot: { planType: 'plus', primary: { usedPercent: 10, windowDurationMins: 300 } },
    resetCredits: {
      availableCount: 2,
      credits: [
        { status: 'available', expiresAt: 1767225600 },
        { status: 'used', expiresAt: 1 },
        { status: 'available' },
      ],
    },
  });
  assert.deepEqual(result.resetCredits, {
    availableCount: 2,
    nextExpiresAt: '2026-01-01T00:00:00.000Z',
  });
  assert.equal(codexRateLimitsToResetCredits(null), undefined);
  assert.equal(codexRateLimitsToResetCredits(undefined), undefined);
  // No finite availableCount: fall back to counting available credits with expiries.
  assert.deepEqual(
    codexRateLimitsToResetCredits({
      credits: [
        { status: 'available', expiresAt: 1767225600 },
        { status: 'available', expiresAt: 1768000000 },
      ],
    }),
    { availableCount: 2, nextExpiresAt: '2026-01-01T00:00:00.000Z' },
  );
});
