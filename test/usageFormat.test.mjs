import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  formatDayShort,
  formatLimitReset,
  formatPercent,
  formatTokens,
  formatUsd,
  limitPaceRemainingPercent,
  limitRemainingPercent,
  limitSections,
  sortUsageModels,
  usageChartPath,
  usageChartPoints,
  usageShareSegments,
} from '../src/renderer/lib/usageFormat.js';

test('format tokens, usd, percent, and short days match T3 conventions', () => {
  assert.equal(formatTokens(0), '0');
  assert.equal(formatTokens(999), '999');
  assert.equal(formatTokens(1000), '1K');
  assert.equal(formatTokens(1250), '1.25K');
  assert.equal(formatTokens(12345), '12.3K');
  assert.equal(formatTokens(999999), '1M');
  assert.equal(formatTokens(1_500_000), '1.5M');
  assert.equal(formatUsd(0), '$0.00');
  assert.equal(formatUsd(1.234), '$1.23');
  assert.equal(formatPercent(0.5), '50.0%');
  assert.equal(formatPercent(0.0004), '<0.1%');
  assert.equal(formatPercent(0.9997), '>99.9%');
  assert.equal(formatDayShort('2026-12-21'), 'Dec 21');
  assert.equal(formatDayShort('bad'), 'bad');
});

test('usageChartPoints and usageChartPath map daily values into a T3-style area chart', () => {
  const daily = [
    { day: '2026-12-20', totalTokens: 100, costUsd: 0.25 },
    { day: '2026-12-21', totalTokens: 300, costUsd: 0 },
  ];
  const tokens = usageChartPoints(daily, 'tokens', { width: 300, height: 100, top: 0 });
  assert.equal(tokens.max, 300);
  assert.deepEqual(
    tokens.points.map((point) => [point.day, point.value, point.x]),
    [
      ['2026-12-20', 100, 0],
      ['2026-12-21', 300, 300],
    ],
  );
  assert.ok(Math.abs(tokens.points[0].y - 200 / 3) < 1e-9);
  assert.equal(tokens.points[1].y, 0);
  const path = usageChartPath(tokens.points);
  assert.ok(path.line.startsWith('M'));
  assert.ok(path.line.includes(' C'));
  assert.ok(path.area.endsWith(' Z'));
  assert.deepEqual(usageChartPath([]), { line: '', area: '' });
  const cost = usageChartPoints(daily, 'cost', { width: 300, height: 100, top: 0 });
  assert.deepEqual(
    cost.points.map((point) => point.value),
    [0.25, 0],
  );
  assert.equal(cost.points[0].y, 0);
  assert.equal(usageChartPoints([], 'tokens').max, 0);
  assert.equal(
    usageChartPoints([{ day: '2026-12-21', totalTokens: 0, costUsd: 0 }], 'tokens', {
      width: 100,
      height: 100,
    }).points[0].y,
    100,
  );
});

test('usageShareSegments splits output into thinking and other output monochrome segments', () => {
  const segments = usageShareSegments({
    uncachedInputTokens: 10,
    cachedInputTokens: 20,
    cacheCreationTokens: 5,
    outputTokens: 8,
    reasoningTokens: 3,
  });
  assert.deepEqual(
    segments.map((segment) => [segment.key, segment.label, segment.value]),
    [
      ['input', 'Input', 10],
      ['cacheRead', 'Cache read', 20],
      ['cacheWrite', 'Cache write', 5],
      ['thinking', 'Thinking', 3],
      ['output', 'Other output', 5],
    ],
  );
  assert.ok(segments.every((segment) => segment.color.startsWith('color-mix(')));
});

test('limit helpers report remaining percent, pace, and reset countdowns', () => {
  const now = Date.UTC(2026, 11, 21, 12);
  const window = {
    usedPercent: 35,
    windowDurationMins: 300,
    resetsAt: new Date(now + 150 * 60_000).toISOString(),
  };
  assert.equal(limitRemainingPercent(window), 65);
  assert.equal(limitRemainingPercent({ usedPercent: 120 }), 0);
  assert.equal(limitRemainingPercent({ usedPercent: -10 }), 100);
  assert.equal(limitPaceRemainingPercent(window, now), 50);
  assert.equal(limitPaceRemainingPercent({ usedPercent: 35 }, now), null);
  assert.equal(
    limitPaceRemainingPercent({ usedPercent: 35, windowDurationMins: 0, resetsAt: window.resetsAt }, now),
    null,
  );
  assert.equal(formatLimitReset(window, now), 'resets in 2h 30m');
  assert.equal(
    formatLimitReset({ resetsAt: new Date(now + 86_400_000 + 3 * 3_600_000).toISOString() }, now),
    'resets in 1d 3h',
  );
  assert.equal(formatLimitReset({ resetsAt: new Date(now + 30_000).toISOString() }, now), 'Resets momentarily');
  assert.equal(formatLimitReset({ resetsAt: new Date(now + 90_000).toISOString() }, now), 'resets in 1m');
  assert.equal(formatLimitReset({ resetsAt: new Date(now - 1000).toISOString() }, now), 'resets now');
  assert.equal(formatLimitReset({}, now), '');
});

test('sortUsageModels sorts by selected metric with unpriced models last for cost', () => {
  const models = [
    { model: 'b', totalTokens: 100, costUsd: 0, costUnknown: false },
    { model: 'u', totalTokens: 500, costUsd: 0, costUnknown: true },
    { model: 'a', totalTokens: 200, costUsd: 1.5, costUnknown: false },
  ];
  assert.deepEqual(
    sortUsageModels(models, 'tokens').map((model) => model.model),
    ['u', 'a', 'b'],
  );
  assert.deepEqual(
    sortUsageModels(models, 'cost').map((model) => model.model),
    ['a', 'b', 'u'],
  );
  assert.deepEqual(
    models.map((model) => model.model),
    ['b', 'u', 'a'],
  );
});

test('limitSections normalizes provider sections and drops junk', () => {
  assert.deepEqual(limitSections(null), []);
  assert.deepEqual(limitSections({ providers: 'x' }), []);
  const sections = limitSections({
    providers: [
      {
        id: 'codex',
        displayName: 'Codex',
        checkedAt: '2026-12-31T00:00:00.000Z',
        windows: [{ id: 'primary' }],
        unavailable: null,
        resetCredits: { availableCount: 2, nextExpiresAt: '2027-01-01T00:00:00.000Z' },
      },
      { id: 'opencode', displayName: 'OpenCode Go' },
      'junk',
      { displayName: 'No id' },
      { id: 'codex2', displayName: 'Zero credits', resetCredits: { availableCount: 0 } },
    ],
  });
  assert.equal(sections.length, 3);
  assert.deepEqual(sections[0].windows, [{ id: 'primary' }]);
  assert.deepEqual(sections[0].resetCredits, {
    availableCount: 2,
    nextExpiresAt: '2027-01-01T00:00:00.000Z',
  });
  assert.deepEqual(sections[1], {
    id: 'opencode',
    displayName: 'OpenCode Go',
    checkedAt: null,
    windows: [],
    unavailable: null,
  });
  assert.equal('resetCredits' in sections[2], false);
});
