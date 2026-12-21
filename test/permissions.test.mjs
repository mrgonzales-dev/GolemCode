import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowMediaPermission } from '../src/main/permissions.mjs';

test('media permission is allowed only for the trusted renderer URL', () => {
  assert.equal(allowMediaPermission('media', 'file:///app/dist/index.html', 'file:///app/dist/index.html'), true);
  assert.equal(allowMediaPermission('media', 'file:///app/dist/index.html#x', 'file:///app/dist/index.html'), true);
  assert.equal(allowMediaPermission('media', 'https://evil.example/', 'file:///app/dist/index.html'), false);
  assert.equal(
    allowMediaPermission('notifications', 'file:///app/dist/index.html', 'file:///app/dist/index.html'),
    false,
  );
  assert.equal(allowMediaPermission('media', 'not a url', 'file:///app/dist/index.html'), false);
  assert.equal(allowMediaPermission('media', 'http://localhost:5199/', 'http://localhost:5199/'), true);
});
