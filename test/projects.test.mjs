import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Chat } from '../src/engine/chat/index.mjs';
import { Store } from '../src/engine/storage/index.mjs';
import { test } from 'node:test';
import {
  PROJECT_TITLE_MAX,
  defaultProjectTitle,
  normalizeProjectTitle,
  normalizeWorkspaceRoot,
  sameWorkspaceRoot,
  workspaceKey,
} from '../src/engine/projects/index.mjs';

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

const model = { providerID: 'test', id: 'demo' };

function projectAdapter() {
  let listener;
  const calls = { creates: [], prompts: [], selects: [], stops: [] };
  const adapter = {
    async catalog() {
      return { version: '2.6.4', models: [model] };
    },
    async connectEvents(fn) {
      listener = fn;
      return { close() {} };
    },
    async create(...args) {
      calls.creates.push(args);
      return 'native';
    },
    async select(...args) {
      calls.selects.push(args);
    },
    async setPermissions() {},
    async active() {
      return false;
    },
    async prompt(...args) {
      calls.prompts.push(args);
    },
    async reply() {},
    async stop(...args) {
      calls.stops.push(args);
    },
  };
  return {
    adapter,
    calls,
    emit(type, data = {}) {
      listener({ type, id: crypto.randomUUID(), data: { sessionID: 'native', ...data } });
    },
  };
}

test('folder selection creates or reuses projects and opens a chat in the project', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-chat-projects-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const work = join(dir, 'work');
  const other = join(dir, 'other');
  await mkdir(work);
  await mkdir(other);
  const { adapter } = projectAdapter();
  const chat = new Chat(adapter, join(dir, 'chats.db'), dir);
  await chat.init();
  const initial = chat.snapshot();
  assert.equal(initial.projects.length, 1);
  assert.equal(initial.projects[0].workspaceRoot, resolve(dir));
  assert.equal(initial.current.directory, resolve(dir));
  assert.equal(initial.current.projectId, initial.projects[0].id);
  assert.equal(initial.currentProjectId, initial.projects[0].id);

  const created = chat.createProject({ workspaceRoot: work });
  assert.equal(created.created, true);
  assert.equal(created.project.title, 'work');
  const reused = chat.createProject({ workspaceRoot: work + '/', title: 'Ignored' });
  assert.equal(reused.created, false);
  assert.equal(reused.project.id, created.project.id);
  chat.open(null, work);
  assert.equal(chat.snapshot().currentProjectId, created.project.id);
  assert.equal(chat.snapshot().current.directory, work);
  assert.equal(chat.snapshot().current.projectId, created.project.id);

  const another = chat.createProject({ workspaceRoot: other, title: 'Other' });
  chat.openProject(another.project.id);
  assert.equal(chat.snapshot().currentProjectId, another.project.id);
  assert.equal(chat.snapshot().current.directory, other);
  const renamed = chat.renameProject(another.project.id, '  Other   Name ');
  assert.equal(renamed.title, 'Other Name');
  assert.throws(() => chat.renameProject(another.project.id, '   '), /80 characters/);
  assert.throws(() => chat.renameProject('missing', 'x'), /unavailable/);

  const removed = chat.deleteProject(another.project.id);
  assert.equal(removed.id, another.project.id);
  assert.deepEqual(removed.deletedChatIds, []);
  assert.equal(existsSync(other), true);
  assert.equal(
    chat.snapshot().projects.some((project) => project.id === another.project.id),
    false,
  );
  assert.equal(chat.snapshot().currentProjectId, created.project.id);
  assert.equal(chat.snapshot().current.directory, work);
  const recreated = chat.createProject({ workspaceRoot: other, title: 'Again' });
  assert.equal(recreated.created, true);
  assert.notEqual(recreated.project.id, another.project.id);
  chat.close();
});

test('chat operations persist projects and current selection across restarts', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-chat-projects-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { adapter, calls, emit } = projectAdapter();
  let chat = new Chat(adapter, path, dir);
  await chat.init();
  await chat.refresh();
  const first = chat.createProject({ workspaceRoot: dir, title: 'Home' }).project;
  chat.openProject(first.id);
  await chat.send({ text: 'hello', model });
  const chatId = chat.snapshot().current.id;
  emit('session.execution.succeeded');
  assert.equal(chat.snapshot().current.turns[0].status, 'completed');
  chat.open(null);
  await chat.send({ text: 'second', model });
  emit('session.execution.succeeded');
  const otherDir = join(dir, 'other');
  await mkdir(otherDir);
  const other = chat.createProject({ workspaceRoot: otherDir }).project;
  chat.open(null, otherDir);
  while (chat.snapshot().connection !== 'ready') await new Promise((resolve) => setTimeout(resolve, 0));
  await chat.send({ text: 'elsewhere', model });
  emit('session.execution.succeeded');
  const otherChatId = chat.snapshot().current.id;
  chat.close();

  chat = new Chat(adapter, path, dir);
  await chat.init();
  assert.deepEqual(chat.snapshot().current.id, otherChatId);
  assert.equal(chat.snapshot().currentProjectId, other.id);
  assert.equal(chat.snapshot().projects.length, 2);
  chat.open(chatId);
  assert.equal(chat.snapshot().currentProjectId, first.id);
  assert.equal(chat.snapshot().current.directory, dir);
  assert.deepEqual(chat.snapshot().history.find((entry) => entry.id === chatId).projectId, first.id);
  chat.open(null);
  assert.equal(chat.snapshot().current.directory, dir);
  assert.equal(calls.prompts.length, 3);
  chat.close();
});

test('deleting a non-empty project requires force and never removes its folder', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-chat-projects-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const work = join(dir, 'work');
  const other = join(dir, 'other');
  await mkdir(work);
  await mkdir(other);
  const { adapter, emit } = projectAdapter();
  const chat = new Chat(adapter, join(dir, 'chats.db'), dir);
  await chat.init();
  await chat.refresh();
  const workProject = chat.createProject({ workspaceRoot: work }).project;
  await chat.open(null, work);
  await chat.send({ text: 'work chat', model });
  emit('session.execution.succeeded');
  const workChat = chat.snapshot().current.id;
  const otherProject = chat.createProject({ workspaceRoot: other }).project;
  chat.openProject(otherProject.id);
  assert.throws(() => chat.deleteProject(workProject.id), /still has chats/);
  assert.equal(
    chat.snapshot().projects.some((project) => project.id === workProject.id),
    true,
  );
  const removed = chat.deleteProject(workProject.id, { force: true });
  assert.deepEqual(removed.deletedChatIds, [workChat]);
  assert.equal(existsSync(work), true);
  assert.equal(
    chat.snapshot().projects.some((project) => project.id === workProject.id),
    false,
  );
  assert.equal(
    chat.snapshot().history.some((entry) => entry.id === workChat),
    false,
  );
  const store = new Store(join(dir, 'chats.db'));
  const loaded = store.load();
  assert.equal(
    loaded.records.some((record) => record.id === workChat),
    false,
  );
  assert.equal(
    loaded.projects.some((project) => project.id === workProject.id),
    false,
  );
  store.close();
  chat.close();
});

test('removing the current chat stays in its project when possible', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-chat-projects-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { adapter, emit } = projectAdapter();
  const chat = new Chat(adapter, join(dir, 'chats.db'), dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'one', model });
  emit('session.execution.succeeded');
  const one = chat.snapshot().current.id;
  chat.open(null);
  await chat.send({ text: 'two', model });
  emit('session.execution.succeeded');
  const two = chat.snapshot().current.id;
  assert.notEqual(one, two);
  const projectId = chat.snapshot().currentProjectId;
  chat.remove(two);
  assert.equal(chat.snapshot().current.id, one);
  assert.equal(chat.snapshot().currentProjectId, projectId);
  chat.remove(one);
  assert.equal(chat.snapshot().history.length, 0);
  assert.equal(chat.snapshot().current.projectId, projectId);
  assert.equal(chat.snapshot().current.directory, resolve(dir));
  chat.close();
});

test('choosing a missing folder fails without changing current project', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-chat-projects-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { adapter } = projectAdapter();
  const chat = new Chat(adapter, join(dir, 'chats.db'), dir);
  await chat.init();
  const before = chat.snapshot().currentProjectId;
  assert.throws(() => chat.open(null, join(dir, 'missing')), /existing folder/);
  assert.equal(chat.snapshot().currentProjectId, before);
  chat.close();
});
