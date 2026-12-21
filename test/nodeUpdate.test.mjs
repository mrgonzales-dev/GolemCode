import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildNodeUpdatePrompt, parseNodeUpdate } from '../src/engine/chat/nodeUpdate.js';

test('buildNodeUpdatePrompt asks for strict JSON title and summary from thread context', () => {
  const prompt = buildNodeUpdatePrompt({
    title: 'Old',
    turns: [{ status: 'completed', text: 'Fix login', items: [{ kind: 'text', text: 'Done' }] }],
  });
  assert.match(prompt, /strict JSON/i);
  assert.match(prompt, /"title"/);
  assert.match(prompt, /"summary"/);
  assert.match(prompt, /fresh, specific title/i);
  assert.match(prompt, /different from the current title/i);
  assert.match(prompt, /Thread: Old/);
  assert.match(prompt, /Fix login/);
});

test('parseNodeUpdate accepts JSON (including fenced), sanitizes both fields, rejects invalid', () => {
  assert.deepEqual(parseNodeUpdate('{"title":"Login retry fix","summary":"Fixing the login retry queue."}'), {
    title: 'Login retry fix',
    summary: 'Fixing the login retry queue.',
  });
  assert.deepEqual(parseNodeUpdate('```json\n{"title":"\\"Retry fix\\"","summary":"Summary: Fixing retry."}\n```'), {
    title: 'Retry fix',
    summary: 'Fixing retry.',
  });
  assert.equal(parseNodeUpdate('not json'), null);
  assert.equal(parseNodeUpdate('{"title":"Only title"}'), null);
  assert.equal(parseNodeUpdate('{"title":"","summary":"text"}'), null);
  assert.equal(parseNodeUpdate('{"title":"x","summary":"   "}'), null);
});
