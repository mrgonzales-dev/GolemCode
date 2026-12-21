import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SUMMARY_CONTEXT_MAX_CHARS } from '../src/engine/chat/summary.mjs';
import { THREAD_UPDATE_PROMPT, buildThreadUpdatePrompt, parseThreadUpdate } from '../src/engine/chat/threadUpdate.mjs';

test('buildThreadUpdatePrompt asks for summary first and a title derived from that summary', () => {
  const record = {
    title: 'Old title',
    turns: [{ status: 'completed', text: 'Fix login', items: [{ kind: 'text', text: 'Done' }] }],
  };
  const prompt = buildThreadUpdatePrompt(record);
  assert.ok(prompt.startsWith(THREAD_UPDATE_PROMPT));
  assert.match(prompt, /Write the summary first, then write the title from that summary/i);
  assert.match(prompt, /derive it from the summary you just wrote/i);
  assert.match(prompt, /"summary":"\.\.\."/);
  assert.match(prompt, /"title":"\.\.\."/);
  assert.match(prompt, /Thread: Old title/);
  assert.match(prompt, /Fix login/);
  assert.doesNotMatch(prompt, /different from the current title/i);
});

test('buildThreadUpdatePrompt includes agent/status options and keeps the context bounded', () => {
  const record = {
    title: 'Long task',
    turns: Array.from({ length: 12 }, (_, index) => ({
      id: 't' + index,
      text: `request ${index} ` + 'x'.repeat(1200),
      attachments: [],
      status: 'completed',
      items: [{ kind: 'text', text: `answer ${index} ` + 'y'.repeat(2000) }],
    })),
  };
  const prompt = buildThreadUpdatePrompt(record, {
    status: 'running',
    agents: [{ id: 'a1', title: 'Inspect docs', status: 'idle' }],
  });
  assert.match(prompt, /Status: running/);
  assert.match(prompt, /Background agents:\n- Inspect docs \[idle\]/);
  const context = prompt.split('Thread context:\n')[1];
  assert.ok(context.length <= SUMMARY_CONTEXT_MAX_CHARS);
});

test('parseThreadUpdate accepts strict/fenced JSON and sanitizes both fields', () => {
  assert.deepEqual(parseThreadUpdate('{"summary":"Fixing the login retry queue.","title":"Login retry fix"}'), {
    summary: 'Fixing the login retry queue.',
    title: 'Login retry fix',
  });
  assert.deepEqual(
    parseThreadUpdate('```json\n{"summary":"Summary: Fixing retry.","title":"\\"Retry fix\\""}\n```'),
    { summary: 'Fixing retry.', title: 'Retry fix' },
  );
});

test('parseThreadUpdate rejects malformed, partial, and empty output', () => {
  for (const bad of [
    'not json',
    '{"summary":"Only summary"}',
    '{"title":"Only title"}',
    '{"summary":"","title":"x"}',
    '{"summary":"x","title":"   "}',
    '[]',
    null,
  ]) {
    assert.equal(parseThreadUpdate(bad), null);
  }
});
