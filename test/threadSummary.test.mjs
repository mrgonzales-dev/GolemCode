import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  SUMMARY_EMPTY_MESSAGE,
  SUMMARY_ERROR_MESSAGE,
  SUMMARY_LOADING_MESSAGE,
  summaryRevealTransition,
  summarySectionView,
} from '../src/renderer/lib/threadSummary.js';

test('summarySectionView shows empty and loading states for the combined section', () => {
  const empty = summarySectionView({ title: 'Fix login retry', summary: '', hasContext: false });
  assert.equal(empty.status, 'empty');
  assert.equal(empty.title, 'Fix login retry');
  assert.equal(empty.message, SUMMARY_EMPTY_MESSAGE);
  assert.equal(empty.canUpdate, false);
  assert.equal(empty.buttonLabel, 'Update thread summary');
  assert.match(empty.buttonTitle, /Start a conversation/);

  const loading = summarySectionView({
    title: 'Fix login retry',
    summary: '',
    summaryRegenerating: true,
    hasContext: true,
  });
  assert.equal(loading.status, 'loading');
  assert.equal(loading.title, 'Fix login retry');
  assert.equal(loading.message, SUMMARY_LOADING_MESSAGE);
  assert.equal(loading.canUpdate, false);
  assert.equal(loading.buttonLabel, 'Updating thread summary');
  assert.equal(loading.buttonTitle, 'Updating thread summary…');
});

test('summarySectionView keeps title and summary visible while updating', () => {
  const ready = summarySectionView({
    title: '  Fix login retry  ',
    summary: '  The user is fixing login.  ',
    summaryUpdated: 42,
    hasContext: true,
  });
  assert.equal(ready.status, 'ready');
  assert.equal(ready.title, 'Fix login retry');
  assert.equal(ready.text, 'The user is fixing login.');
  assert.equal(ready.updated, 42);
  assert.equal(ready.canUpdate, true);
  assert.equal(ready.buttonLabel, 'Update thread summary');
  assert.equal(ready.buttonTitle, 'Update thread summary');

  const loading = summarySectionView({
    title: 'Fix login retry',
    summary: 'The user is fixing login.',
    summaryUpdated: 42,
    summaryRegenerating: true,
    hasContext: true,
  });
  assert.equal(loading.status, 'ready');
  assert.equal(loading.loading, true);
  assert.equal(loading.canUpdate, false);
  assert.equal(loading.title, 'Fix login retry');
  assert.equal(loading.text, 'The user is fixing login.');
  assert.equal(loading.buttonLabel, 'Updating thread summary');
});

test('summarySectionView shows error state only without an existing summary', () => {
  const error = summarySectionView({ summary: '', error: 'Provider unavailable.' });
  assert.equal(error.status, 'error');
  assert.equal(error.message, 'Provider unavailable.');
  assert.equal(error.canUpdate, true);

  const fallback = summarySectionView({ summary: '', error: '' });
  assert.equal(fallback.status, 'empty');
  assert.equal(fallback.message, SUMMARY_EMPTY_MESSAGE);
  assert.equal(SUMMARY_ERROR_MESSAGE, 'Could not update this thread summary.');
});

test('summaryRevealTransition shimmers during update then reveals new text', () => {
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
