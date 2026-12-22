import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MAX_WORKSPACE_IMAGE_BYTES, readWorkspaceImage } from '../src/main/workspaceImages.mjs';

const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
const jpeg = Uint8Array.from([255, 216, 255, 224, 0, 16]);
const gif = Uint8Array.from(Buffer.from('GIF89a', 'ascii'));
const webp = Uint8Array.from(Buffer.from('RIFF0000WEBP', 'ascii'));

async function makeTempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'golem-workspace-images-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('readWorkspaceImage reads supported images by relative and absolute path', async (t) => {
  const root = await makeTempDir(t);
  await mkdir(join(root, 'nested'));
  await writeFile(join(root, 'shot.png'), png);
  await writeFile(join(root, 'nested', 'chart.jpg'), jpeg);
  await writeFile(join(root, 'anim.gif'), gif);
  await writeFile(join(root, 'photo.webp'), webp);
  await writeFile(join(root, 'no-extension'), png);

  assert.equal(MAX_WORKSPACE_IMAGE_BYTES, 10 * 1024 * 1024);

  const byRelative = await readWorkspaceImage(root, 'shot.png');
  assert.equal(byRelative.name, 'shot.png');
  assert.equal(byRelative.mime, 'image/png');
  assert.deepEqual([...byRelative.bytes], [...png]);

  const byAbsolute = await readWorkspaceImage(root, join(root, 'nested', 'chart.jpg'));
  assert.equal(byAbsolute.name, 'chart.jpg');
  assert.equal(byAbsolute.mime, 'image/jpeg');
  assert.deepEqual([...byAbsolute.bytes], [...jpeg]);

  assert.equal((await readWorkspaceImage(root, 'anim.gif')).mime, 'image/gif');
  assert.equal((await readWorkspaceImage(root, 'photo.webp')).mime, 'image/webp');
  assert.equal((await readWorkspaceImage(root, 'no-extension')).mime, 'image/png');
});

test('readWorkspaceImage rejects paths outside the project and symlink escapes', async (t) => {
  const base = await makeTempDir(t);
  const root = join(base, 'project');
  const outside = join(base, 'outside.png');
  await mkdir(root);
  await writeFile(outside, png);
  await writeFile(join(root, 'inside.png'), png);
  await symlink(outside, join(root, 'escape.png'));

  await assert.rejects(() => readWorkspaceImage(root, '../outside.png'), {
    message: 'That path is outside this project.',
  });
  await assert.rejects(() => readWorkspaceImage(root, outside), {
    message: 'That path is outside this project.',
  });
  await assert.rejects(() => readWorkspaceImage(root, 'escape.png'), {
    message: 'That path is outside this project.',
  });
});

test('readWorkspaceImage rejects directories, missing paths, bad bytes, and oversized files', async (t) => {
  const root = await makeTempDir(t);
  await mkdir(join(root, 'folder'));
  await writeFile(join(root, 'fake.png'), 'plain text');
  await writeFile(join(root, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  await writeFile(join(root, 'large.png'), Uint8Array.from([...png, 1, 2, 3]));

  await assert.rejects(() => readWorkspaceImage(root, 'folder'), {
    message: 'Only regular image files can be embedded.',
  });
  await assert.rejects(() => readWorkspaceImage(root, 'missing.png'), {
    message: 'Image not found.',
  });
  await assert.rejects(() => readWorkspaceImage(root, ''), {
    message: 'Image path is required.',
  });
  await assert.rejects(() => readWorkspaceImage(root, 'bad\0.png'), {
    message: 'Image path is required.',
  });
  await assert.rejects(() => readWorkspaceImage(root, 'fake.png'), {
    message: 'Only PNG, JPEG, GIF, and WebP images can be embedded.',
  });
  await assert.rejects(() => readWorkspaceImage(root, 'icon.svg'), {
    message: 'Only PNG, JPEG, GIF, and WebP images can be embedded.',
  });
  await assert.rejects(() => readWorkspaceImage(root, 'large.png', { maxBytes: 10 }), {
    message: 'Image must be 10 MB or smaller.',
  });
  await assert.rejects(() => readWorkspaceImage(join(root, 'missing-root'), 'shot.png'), {
    message: 'Project folder is unavailable.',
  });
});
