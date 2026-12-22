import assert from 'node:assert/strict';
import {
  chmod,
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  readlink,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  EDITOR_CONFLICT_MESSAGE,
  EDITOR_OUTSIDE_MESSAGE,
  MAX_EDITOR_FILE_BYTES,
  currentWorkspaceRoot,
  listEditorDirectory,
  readEditorFile,
  writeEditorFile,
} from '../src/main/editorFiles.mjs';

async function makeTempDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'golem-editor-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('currentWorkspaceRoot prefers current project workspaceRoot and falls back', () => {
  const root = '/tmp/project-a';
  assert.equal(
    currentWorkspaceRoot({
      currentProjectId: 'p1',
      listProjects: () => [{ id: 'p1', workspaceRoot: root }],
    }),
    root,
  );
  assert.equal(
    currentWorkspaceRoot({
      currentProjectId: 'missing',
      current: { directory: '/tmp/current-dir' },
      listProjects: () => [{ id: 'p1', workspaceRoot: root }],
    }),
    '/tmp/current-dir',
  );
  assert.equal(
    currentWorkspaceRoot({
      currentProjectId: null,
      defaultDirectory: '/tmp/default-dir',
      listProjects: () => [],
    }),
    '/tmp/default-dir',
  );
  assert.throws(() => currentWorkspaceRoot({}), { message: 'Open a project first.' });
});

test('readEditorFile reads text, accepts absolute paths, and rejects escapes and non-files', async (t) => {
  const base = await makeTempDir(t);
  const root = path.join(base, 'project');
  const outside = path.join(base, 'outside.txt');
  await mkdir(root);
  await writeFile(outside, 'outside');
  await writeFile(path.join(root, 'hello.txt'), 'hello\r\nworld');
  await mkdir(path.join(root, 'folder'));
  await symlink(outside, path.join(root, 'escape-link'));

  const file = await readEditorFile(root, 'hello.txt');
  assert.equal(file.path, 'hello.txt');
  assert.equal(file.kind, 'text');
  assert.equal(file.content, 'hello\r\nworld');
  assert.equal(file.size, Buffer.byteLength('hello\r\nworld'));
  assert.equal(typeof file.mtimeMs, 'number');

  const absolute = await readEditorFile(root, path.join(root, 'hello.txt'));
  assert.equal(absolute.path, 'hello.txt');
  assert.equal(absolute.content, 'hello\r\nworld');

  await assert.rejects(() => readEditorFile(root, '../outside.txt'), { message: EDITOR_OUTSIDE_MESSAGE });
  await assert.rejects(() => readEditorFile(root, outside), { message: EDITOR_OUTSIDE_MESSAGE });
  await assert.rejects(() => readEditorFile(root, 'escape-link'), { message: EDITOR_OUTSIDE_MESSAGE });
  await assert.rejects(() => readEditorFile(root, 'folder'), { message: 'Only regular files can be opened.' });
  await assert.rejects(() => readEditorFile(root, 'missing.txt'), { message: 'File not found.' });
  await assert.rejects(() => readEditorFile(path.join(base, 'missing-root'), 'hello.txt'), {
    message: 'Project folder is unavailable.',
  });
  await assert.rejects(() => readEditorFile(outside, 'hello.txt'), { message: 'Project folder is unavailable.' });
});

test('readEditorFile detects binary and oversized files', async (t) => {
  const root = await makeTempDir(t);
  await writeFile(path.join(root, 'nul.bin'), Buffer.from([0x61, 0x00, 0x62]));
  await writeFile(path.join(root, 'invalid.bin'), Buffer.from([0xff, 0xfe, 0x41]));
  await writeFile(path.join(root, 'large.txt'), Buffer.alloc(MAX_EDITOR_FILE_BYTES + 1, 97));

  const nul = await readEditorFile(root, 'nul.bin');
  assert.equal(nul.kind, 'binary');
  assert.equal(nul.content, null);
  assert.equal(nul.path, 'nul.bin');

  const invalid = await readEditorFile(root, 'invalid.bin');
  assert.equal(invalid.kind, 'binary');
  assert.equal(invalid.content, null);

  const large = await readEditorFile(root, 'large.txt');
  assert.equal(large.kind, 'large');
  assert.equal(large.content, null);
  assert.equal(large.size, MAX_EDITOR_FILE_BYTES + 1);
});

test('writeEditorFile writes atomically, preserves mode, handles conflicts and errors', async (t) => {
  const root = await makeTempDir(t);
  const filePath = path.join(root, 'note.txt');
  await writeFile(filePath, 'old');

  const before = await stat(filePath);
  await new Promise((resolve) => setTimeout(resolve, 15));
  const result = await writeEditorFile(root, 'note.txt', 'new\r\nline', { expectedMtimeMs: before.mtimeMs });
  assert.equal(result.path, 'note.txt');
  assert.equal(result.size, Buffer.byteLength('new\r\nline'));
  assert.equal(await readFile(filePath, 'utf8'), 'new\r\nline');
  const after = await stat(filePath);
  assert.equal(result.mtimeMs, after.mtimeMs);
  assert.ok(after.mtimeMs > before.mtimeMs);
  assert.deepEqual(
    (await readdir(root)).filter((name) => name.endsWith('.tmp')),
    [],
  );

  await chmod(filePath, 0o640);
  await writeEditorFile(root, 'note.txt', 'mode');
  assert.equal((await stat(filePath)).mode & 0o777, 0o640);

  const realPath = path.join(root, 'real.txt');
  const linkPath = path.join(root, 'link.txt');
  await writeFile(realPath, 'before');
  await symlink(realPath, linkPath);
  const linkResult = await writeEditorFile(root, 'link.txt', 'after');
  assert.equal(linkResult.path, 'real.txt');
  assert.equal(await readFile(realPath, 'utf8'), 'after');
  assert.ok((await lstat(linkPath)).isSymbolicLink());
  assert.equal(await readlink(linkPath), realPath);

  const current = await stat(filePath);
  await assert.rejects(() => writeEditorFile(root, 'note.txt', 'clobber', { expectedMtimeMs: current.mtimeMs - 1 }), {
    message: EDITOR_CONFLICT_MESSAGE,
  });
  assert.equal(await readFile(filePath, 'utf8'), 'mode');
  await writeEditorFile(root, 'note.txt', 'forced', { expectedMtimeMs: null });
  assert.equal(await readFile(filePath, 'utf8'), 'forced');

  await assert.rejects(() => writeEditorFile(root, 'new.txt', 'content'), { message: 'File not found.' });
  await assert.rejects(() => writeEditorFile(root, 'new.txt', 'content', { expectedMtimeMs: null }), {
    message: 'File not found.',
  });
  assert.ok(!(await readdir(root)).includes('new.txt'));

  await mkdir(path.join(root, 'folder'));
  await assert.rejects(() => writeEditorFile(root, 'folder', 'content'), {
    message: 'Only regular files can be opened.',
  });
  await assert.rejects(() => writeEditorFile(root, 'note.txt', 'a'.repeat(MAX_EDITOR_FILE_BYTES + 1)), {
    message: 'This file is too large to save.',
  });
  await assert.rejects(() => writeEditorFile(path.join(root, 'missing-root'), 'note.txt', 'content'), {
    message: 'Project folder is unavailable.',
  });
});

test('listEditorDirectory sorts, filters, truncates, and rejects escapes', async (t) => {
  const root = await makeTempDir(t);
  await mkdir(path.join(root, 'zeta'));
  await mkdir(path.join(root, 'AlphaDir'));
  await mkdir(path.join(root, 'src'));
  await mkdir(path.join(root, 'node_modules'));
  await mkdir(path.join(root, '.git'));
  await mkdir(path.join(root, 'dist'));
  await mkdir(path.join(root, 'out'));
  await writeFile(path.join(root, 'beta.txt'), 'b');
  await writeFile(path.join(root, 'Alpha.txt'), 'a');
  await writeFile(path.join(root, 'src', 'app.js'), 'x');
  await writeFile(path.join(root, '.git', 'config'), 'x');
  await writeFile(path.join(root, 'node_modules', 'pkg.js'), 'x');
  await writeFile(path.join(root, 'dist', 'out.js'), 'x');
  await writeFile(path.join(root, 'out', 'x.js'), 'x');
  await symlink(path.join(root, 'beta.txt'), path.join(root, 'link.txt'));

  const rootListing = await listEditorDirectory(root);
  assert.equal(rootListing.path, '');
  assert.deepEqual(
    rootListing.entries.map((entry) => entry.name),
    ['AlphaDir', 'src', 'zeta', 'Alpha.txt', 'beta.txt'],
  );
  assert.equal(rootListing.truncated, false);
  assert.deepEqual((await listEditorDirectory(root, 'src')).entries, [
    { name: 'app.js', path: 'src/app.js', kind: 'file' },
  ]);

  const base = await makeTempDir(t);
  const big = path.join(base, 'big');
  await mkdir(big);
  await Promise.all(
    Array.from({ length: 501 }, (_, index) =>
      writeFile(path.join(big, `file-${String(index).padStart(4, '0')}.txt`), ''),
    ),
  );
  const truncated = await listEditorDirectory(big);
  assert.equal(truncated.entries.length, 500);
  assert.equal(truncated.truncated, true);

  await assert.rejects(() => listEditorDirectory(root, '../'), { message: EDITOR_OUTSIDE_MESSAGE });
  await assert.rejects(() => listEditorDirectory(root, base), { message: EDITOR_OUTSIDE_MESSAGE });
  await assert.rejects(() => listEditorDirectory(root, 'missing'), { message: 'Directory not found.' });
  await assert.rejects(() => listEditorDirectory(root, 'beta.txt'), { message: 'Not a directory.' });
  await assert.rejects(() => listEditorDirectory(path.join(root, 'missing-root')), {
    message: 'Project folder is unavailable.',
  });
});
