import assert from 'node:assert/strict';
import { test } from 'node:test';
import { steerMarker, visibleQueuedItems } from '../src/renderer/lib/queueDisplay.js';

test('steer marker reflects pending, delivered, cancelled, and promoted states', () => {
  assert.deepEqual(steerMarker({ status: 'pending' }), {
    label: 'Steer · waiting to be read',
    title: 'Waiting for the agent to read this. It reads steers between steps, after a running command finishes.',
  });
  assert.equal(steerMarker({ status: 'delivered' }).label, 'Steer');
  assert.equal(steerMarker({ status: 'delivered' }).title, 'Steered the active turn');
  assert.equal(
    steerMarker({ status: 'delivered', promoted: true }).title,
    'Originally queued, then promoted to steer the active turn',
  );
  assert.equal(steerMarker({ status: 'cancelled' }).label, 'Steer · not delivered');
});

test('queued visible items collapse after three rows and expand on demand', () => {
  const queue = ['a', 'b', 'c'].map((id) => ({ id }));
  assert.deepEqual(visibleQueuedItems(queue, false), { items: queue, hidden: 0 });
  const many = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
  assert.deepEqual(visibleQueuedItems(many, false), { items: many.slice(0, 2), hidden: 2 });
  assert.deepEqual(visibleQueuedItems(many, true), { items: many, hidden: 0 });
});
