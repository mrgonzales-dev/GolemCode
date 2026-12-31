import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowMediaPermission, allowRendererPermission } from '../src/main/permissions.mjs';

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

test('renderer clipboard writes are allowed only for the trusted renderer URL', () => {
  const fileUrl = 'file:///app/dist/index.html';
  for (const permission of ['clipboard-write', 'clipboard-sanitized-write']) {
    assert.equal(allowRendererPermission(permission, fileUrl, fileUrl), true, permission);
    assert.equal(allowRendererPermission(permission, fileUrl + '#selection', fileUrl), true, permission + ' hash');
    assert.equal(
      allowRendererPermission(permission, 'http://localhost:5199/', 'http://localhost:5199/'),
      true,
      permission + ' dev',
    );
    assert.equal(
      allowRendererPermission(permission, 'https://evil.example/', fileUrl),
      false,
      permission + ' evil origin',
    );
    assert.equal(
      allowRendererPermission(permission, 'file:///etc/passwd', fileUrl),
      false,
      permission + ' other local file',
    );
  }
});

test('renderer permission policy still denies clipboard reads and unrelated permissions', () => {
  const fileUrl = 'file:///app/dist/index.html';
  assert.equal(allowRendererPermission('clipboard-read', fileUrl, fileUrl), false);
  assert.equal(allowRendererPermission('notifications', fileUrl, fileUrl), false);
  assert.equal(allowRendererPermission('geolocation', fileUrl, fileUrl), false);
  assert.equal(allowRendererPermission('media', fileUrl, fileUrl), true);
  assert.equal(allowRendererPermission('media', 'https://evil.example/', fileUrl), false);
});
