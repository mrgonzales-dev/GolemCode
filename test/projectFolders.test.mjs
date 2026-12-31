import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { test } from 'node:test';
import { browseProjectFolders } from '../src/main/projectFolders.mjs';

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'golem-finder-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, 'Work Space', 'Nested'), { recursive: true });
  await mkdir(join(home, 'Side work'));
  await mkdir(join(home, '.config'));
  await writeFile(join(home, 'Working.txt'), '');
  return home;
}

test('the finder lists and ranks directories, with explicit searches for hidden entries', async (t) => {
  const home = await fixture(t);
  const initial = await browseProjectFolders('~/', home);
  assert.equal(initial.target, home + sep);
  assert.deepEqual(
    initial.folders.map(({ name }) => name),
    ['Side work', 'Work Space'],
  );
  const filtered = await browseProjectFolders('~/work', home);
  assert.deepEqual(
    filtered.folders.map(({ name }) => name),
    ['Work Space', 'Side work'],
  );
  assert.equal(filtered.target, null);
  assert.deepEqual(
    (await browseProjectFolders('~/.c', home)).folders.map(({ name }) => name),
    ['.config'],
  );
  assert.equal((await browseProjectFolders(join(home, 'Work Space'), home)).target, join(home, 'Work Space') + sep);
});

test('the finder traverses selected folders, parents, and directory links', async (t) => {
  const home = await fixture(t);
  const nested = await browseProjectFolders(`~${sep}Work Space${sep}`, home);
  assert.equal(nested.parent, home + sep);
  assert.deepEqual(nested.folders, [{ name: 'Nested', path: join(home, 'Work Space', 'Nested') + sep }]);
  assert.equal((await browseProjectFolders(nested.directory + '..', home)).target, home + sep);
  await symlink(join(home, 'Work Space'), join(home, 'Link'), 'junction');
  assert.equal((await browseProjectFolders('Link', home)).target, join(home, 'Link') + sep);
});

test('the finder handles missing paths and rejects invalid inputs', async (t) => {
  const home = await fixture(t);
  assert.equal((await browseProjectFolders('~/missing', home)).target, null);
  assert.equal((await browseProjectFolders('~/Working.txt', home)).target, null);
  await assert.rejects(browseProjectFolders('~/missing/', home), /could not be opened/);
  await assert.rejects(browseProjectFolders('\0', home), /valid folder path/);
});
