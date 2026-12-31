import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CloseGate } from '../src/main/closeGate.mjs';

test('first close attempt blocks and notifies; duplicate attempts block silently', () => {
  const gate = new CloseGate();
  assert.deepEqual(gate.attempt(), { block: true, notify: true });
  assert.deepEqual(gate.attempt(), { block: true, notify: false });
});

test('denying the close resets pending so the next attempt notifies again', () => {
  const gate = new CloseGate();
  gate.attempt();
  assert.deepEqual(gate.resolve(false), { close: false });
  assert.deepEqual(gate.attempt(), { block: true, notify: true });
});

test('allowing the close forces it and later attempts pass through', () => {
  const gate = new CloseGate();
  gate.attempt();
  assert.deepEqual(gate.resolve(true), { close: true });
  assert.deepEqual(gate.attempt(), { block: false, notify: false });
});

test('resetPending clears an unanswered renderer request', () => {
  const gate = new CloseGate();
  gate.attempt();
  gate.resetPending();
  assert.deepEqual(gate.attempt(), { block: true, notify: true });
});

test('a forced gate stays open even if resolve is called again', () => {
  const gate = new CloseGate();
  gate.attempt();
  gate.resolve(true);
  assert.deepEqual(gate.resolve(false), { close: false });
  assert.deepEqual(gate.attempt(), { block: false, notify: false });
});
