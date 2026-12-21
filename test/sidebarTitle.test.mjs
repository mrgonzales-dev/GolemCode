import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatRowStatus, threadSummaryAction } from '../src/renderer/lib/sidebarTitle.js';

test('chatRowStatus prioritizes busy over updating the summary', () => {
  assert.equal(chatRowStatus({ busy: true, summaryRegenerating: true }), 'working');
  assert.equal(chatRowStatus({ busy: false, summaryRegenerating: true }), 'regenerating');
  assert.equal(chatRowStatus({ busy: false, summaryRegenerating: false }), 'idle');
});

test('threadSummaryAction stays enabled while working and disables only while updating', () => {
  assert.deepEqual(threadSummaryAction({ title: 'Login fix', busy: false, summaryRegenerating: false }), {
    disabled: false,
    ariaLabel: 'Update thread summary for Login fix',
    title: 'Update thread summary',
  });
  assert.deepEqual(threadSummaryAction({ title: 'Login fix', busy: false, summaryRegenerating: true }), {
    disabled: true,
    ariaLabel: 'Updating thread summary for Login fix',
    title: 'Updating thread summary…',
  });
  assert.deepEqual(threadSummaryAction({ title: 'Login fix', busy: true, summaryRegenerating: false }), {
    disabled: false,
    ariaLabel: 'Update thread summary for Login fix',
    title: 'Update thread summary',
  });
});
