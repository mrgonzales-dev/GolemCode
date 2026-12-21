import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TITLE_MAX_CHARS, sanitizeGeneratedTitle } from '../src/engine/chat/titles.mjs';

test('sanitizeGeneratedTitle cleans model output and rejects empty/sentinel titles', () => {
  assert.equal(sanitizeGeneratedTitle('  "Fix the   login bug."  '), 'Fix the login bug');
  assert.equal(sanitizeGeneratedTitle('Title: Ship retry queue'), 'Ship retry queue');
  assert.equal(sanitizeGeneratedTitle('```text\nFix login retry\n```'), 'Fix login retry');
  assert.equal(sanitizeGeneratedTitle('## Login retry fix\nExtra explanation'), 'Login retry fix');
  assert.equal(sanitizeGeneratedTitle('"New chat"'), null);
  assert.equal(sanitizeGeneratedTitle('   \n  '), null);
  assert.equal(sanitizeGeneratedTitle(null), null);
  assert.equal(sanitizeGeneratedTitle('a'.repeat(120)).length, TITLE_MAX_CHARS);
});
