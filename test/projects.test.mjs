import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import {
  PROJECT_TITLE_MAX,
  defaultProjectTitle,
  normalizeProjectTitle,
  normalizeWorkspaceRoot,
  sameWorkspaceRoot,
  workspaceKey,
} from '../desktop/projects.mjs';

test('normalizeWorkspaceRoot trims and resolves paths and validates folders when asked', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-projects-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal(normalizeWorkspaceRoot('  ' + dir + '  '), resolve(dir));
  assert.equal(normalizeWorkspaceRoot('  ' + dir + '  ', { mustExist: true }), resolve(dir));
  assert.throws(() => normalizeWorkspaceRoot('   '), /existing folder/);
  assert.throws(() => normalizeWorkspaceRoot(join(dir, 'missing'), { mustExist: true }), /existing folder/);
  const file = join(dir, 'file.txt');
  await writeFile(file, 'x');
  assert.throws(() => normalizeWorkspaceRoot(file, { mustExist: true }), /existing folder/);
});

test('workspaceKey compares resolved paths', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-projects-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal(sameWorkspaceRoot(dir, dir + '/'), true);
  assert.equal(workspaceKey(dir), process.platform === 'win32' ? resolve(dir).toLowerCase() : resolve(dir));
  assert.equal(sameWorkspaceRoot(dir, join(dir, 'child')), false);
});

test('project titles infer from folder, truncate defaults, and validate renames', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-projects-long-name-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal(defaultProjectTitle('/home/user/My   App'), 'My App');
  assert.equal(defaultProjectTitle('/'), '/');
  assert.equal(defaultProjectTitle(dir).length <= PROJECT_TITLE_MAX, true);
  assert.equal(normalizeProjectTitle('  Alpha   Beta  '), 'Alpha Beta');
  assert.throws(() => normalizeProjectTitle('   '), /80 characters/);
  assert.throws(() => normalizeProjectTitle('x'.repeat(PROJECT_TITLE_MAX + 1)), /80 characters/);
});
