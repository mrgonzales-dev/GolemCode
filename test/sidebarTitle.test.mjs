import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatRowStatus, titleRegenerationAction } from '../src/renderer/lib/sidebarTitle.js';

test('chatRowStatus prioritizes busy over regenerating', () => {
  assert.equal(chatRowStatus({ busy: true, titleRegenerating: true }), 'working');
  assert.equal(chatRowStatus({ busy: false, titleRegenerating: true }), 'regenerating');
  assert.equal(chatRowStatus({ busy: false, titleRegenerating: false }), 'idle');
});

test('titleRegenerationAction labels and disables pending/busy rows', () => {
  assert.deepEqual(titleRegenerationAction({ title: 'Login fix', busy: false, titleRegenerating: false }), {
    disabled: false,
    ariaLabel: 'Regenerate title for Login fix',
    title: 'Regenerate title',
  });
  assert.deepEqual(titleRegenerationAction({ title: 'Login fix', busy: false, titleRegenerating: true }), {
    disabled: true,
    ariaLabel: 'Regenerating title for Login fix',
    title: 'Regenerating title…',
  });
  assert.deepEqual(titleRegenerationAction({ title: 'Login fix', busy: true, titleRegenerating: false }), {
    disabled: true,
    ariaLabel: 'Regenerate title for Login fix',
    title: 'Wait for this chat to finish before regenerating its title',
  });
});
