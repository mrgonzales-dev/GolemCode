import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_SAVED_DRAFTS, clearDraft, readDraft, writeDraft } from '../src/renderer/lib/threadDrafts.js';

test('draft cache stores, refreshes order, clears and caps entries', () => {
  const map = new Map();
  assert.equal(readDraft(map, 'a'), null);
  writeDraft(map, 'a', { text: 'hello', attachments: [] });
  assert.deepEqual(readDraft(map, 'a'), { text: 'hello', attachments: [] });
  for (let i = 0; i < MAX_SAVED_DRAFTS + 5; i++) writeDraft(map, 'k' + i, { text: String(i), attachments: [] });
  assert.equal(map.size, MAX_SAVED_DRAFTS);
  assert.equal(readDraft(map, 'a'), null);
  writeDraft(map, 'k5', { text: 'updated', attachments: [] });
  assert.equal(readDraft(map, 'k5').text, 'updated');
  clearDraft(map, 'k5');
  assert.equal(readDraft(map, 'k5'), null);
});
