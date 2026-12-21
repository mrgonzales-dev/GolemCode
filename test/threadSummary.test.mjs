import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  SUMMARY_EMPTY_MESSAGE,
  SUMMARY_ERROR_MESSAGE,
  SUMMARY_LOADING_MESSAGE,
  summaryRevealTransition,
  summarySectionView,
  titleSectionView,
} from '../src/renderer/lib/threadSummary.js';

test('summarySectionView shows empty and loading states', () => {
  const empty = summarySectionView({ summary: '', hasContext: false });
  assert.equal(empty.status, 'empty');
  assert.equal(empty.message, SUMMARY_EMPTY_MESSAGE);
  assert.equal(empty.canRegenerate, false);
  assert.equal(empty.buttonLabel, 'Regenerate summary');

  const loading = summarySectionView({ summary: '', summaryRegenerating: true, hasContext: true });
  assert.equal(loading.status, 'loading');
  assert.equal(loading.message, SUMMARY_LOADING_MESSAGE);
  assert.equal(loading.canRegenerate, false);
  assert.equal(loading.buttonLabel, 'Regenerating summary');
});

test('summarySectionView shows ready summary and allows refresh while keeping text visible', () => {
  const ready = summarySectionView({ summary: '  The user is fixing login.  ', summaryUpdated: 42, hasContext: true });
  assert.equal(ready.status, 'ready');
  assert.equal(ready.text, 'The user is fixing login.');
  assert.equal(ready.updated, 42);
  assert.equal(ready.canRegenerate, true);
  assert.equal(ready.buttonLabel, 'Regenerate summary');
  assert.equal(ready.buttonTitle, 'Regenerate summary');

  const refreshing = summarySectionView({
    summary: 'The user is fixing login.',
    summaryRegenerating: true,
    hasContext: true,
  });
  assert.equal(refreshing.status, 'ready');
  assert.equal(refreshing.loading, true);
  assert.equal(refreshing.text, 'The user is fixing login.');
  assert.equal(refreshing.canRegenerate, false);
});

test('summarySectionView shows error state only without an existing summary', () => {
  const error = summarySectionView({ summary: '', error: 'Provider unavailable.' });
  assert.equal(error.status, 'error');
  assert.equal(error.message, 'Provider unavailable.');
  assert.equal(error.canRegenerate, true);

  const fallback = summarySectionView({ summary: '', error: '' });
  assert.equal(fallback.status, 'empty');
  assert.equal(fallback.message, SUMMARY_EMPTY_MESSAGE);
  assert.equal(SUMMARY_ERROR_MESSAGE, 'Could not summarize this thread.');
});

test('titleSectionView shows the thread title and regenerate action states', () => {
  const ready = titleSectionView({ title: '  Fix login retry  ', hasContext: true });
  assert.equal(ready.text, 'Fix login retry');
  assert.equal(ready.loading, false);
  assert.equal(ready.canRegenerate, true);
  assert.equal(ready.buttonLabel, 'Regenerate title');
  assert.equal(ready.buttonTitle, 'Regenerate title');

  const loading = titleSectionView({ title: 'Fix login retry', titleRegenerating: true, hasContext: true });
  assert.equal(loading.loading, true);
  assert.equal(loading.canRegenerate, false);
  assert.equal(loading.buttonLabel, 'Regenerating title');
  assert.equal(loading.buttonTitle, 'Regenerating title…');

  const empty = titleSectionView({ title: 'New chat', hasContext: false });
  assert.equal(empty.canRegenerate, false);
  assert.match(empty.buttonTitle, /completed assistant reply/);
});

test('summaryRevealTransition shimmers during regeneration then reveals new text', () => {
  const idle = { observing: false, snapshot: null, revealId: null };
  assert.equal(summaryRevealTransition(idle, { regenerating: false, identity: '1:old', text: 'old' }).revealing, false);
  const loading = summaryRevealTransition(null, { regenerating: true, identity: '2:old', text: 'old' });
  assert.deepEqual(loading.state, { observing: true, snapshot: '2:old', revealId: null });
  assert.equal(loading.revealing, false);
  const done = summaryRevealTransition(loading.state, { regenerating: false, identity: '3:new', text: 'new' });
  assert.equal(done.revealing, true);
  assert.equal(done.state.revealId, '3:new');
  assert.equal(
    summaryRevealTransition(done.state, { regenerating: false, identity: '3:new', text: 'new' }).revealing,
    true,
  );
  assert.equal(
    summaryRevealTransition(loading.state, { regenerating: false, identity: '3:', text: '' }).revealing,
    false,
  );
});
