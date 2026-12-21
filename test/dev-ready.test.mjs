import assert from 'node:assert/strict';
import { test } from 'node:test';
import { waitForUrl } from '../src/main/dev-ready.mjs';

test('waitForUrl retries until the server responds ok', async () => {
  let calls = 0;
  const responses = [new Error('refused'), { ok: false }, { ok: true }];
  await waitForUrl('http://localhost:5199/', {
    interval: 1,
    timeout: 1000,
    fetchImpl: async () => {
      const next = responses[calls++];
      if (next instanceof Error) throw next;
      return next;
    },
  });
  assert.equal(calls, 3);
});

test('waitForUrl rejects after the timeout', async () => {
  let calls = 0;
  await assert.rejects(
    waitForUrl('http://localhost:5199/', {
      interval: 5,
      timeout: 30,
      fetchImpl: async () => {
        calls += 1;
        throw new Error('refused');
      },
    }),
    /did not start/,
  );
  assert.ok(calls >= 2);
});
