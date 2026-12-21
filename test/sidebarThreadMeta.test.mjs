import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Chat } from '../src/engine/chat/index.mjs';
import { Store } from '../src/engine/storage/index.mjs';

const adapter = {
  async catalog() {
    return { version: '2.6.4', models: [] };
  },
  async connectEvents() {
    return { close() {} };
  },
  async create() {
    return 'native';
  },
  async select() {},
  async setPermissions() {},
  async active() {
    return false;
  },
};

test('snapshot history includes created time and working metadata', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-sidebar-meta-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const store = new Store(path);
  const root = resolve(dir);
  const project = {
    id: randomUUID(),
    title: 'Workspace',
    workspaceRoot: root,
    created: 1,
    updated: 1,
  };
  store.saveProject(project);
  store.saveChat({
    id: 'a',
    projectId: project.id,
    directory: root,
    title: 'Alpha',
    created: 50,
    updated: 400,
    turns: [],
  });
  store.setCurrent('a');
  store.setCurrentProject(project.id);
  store.close();

  const chat = new Chat(adapter, path, dir);
  await chat.init();
  let entry = chat.snapshot().history.find((record) => record.id === 'a');
  assert.equal(entry.created, 50);
  assert.equal(entry.busy, false);
  assert.equal(entry.workingSince, null);

  chat.runs.set('a', { kind: 'prompt', turn: { id: 'turn-1', created: 300 } });
  entry = chat.snapshot().history.find((record) => record.id === 'a');
  assert.equal(entry.busy, true);
  assert.equal(entry.workingSince, 300);
  chat.runs.delete('a');

  chat.pendingResumes.add('a');
  entry = chat.snapshot().history.find((record) => record.id === 'a');
  assert.equal(entry.busy, true);
  assert.equal(entry.workingSince, 400);
  chat.close();
});

test('snapshot history marks a thread working while a child agent is working', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-sidebar-agent-meta-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const store = new Store(path);
  const root = resolve(dir);
  const project = {
    id: randomUUID(),
    title: 'Workspace',
    workspaceRoot: root,
    created: 1,
    updated: 1,
  };
  store.saveProject(project);
  store.saveChat({
    id: 'a',
    projectId: project.id,
    directory: root,
    title: 'Alpha',
    created: 50,
    updated: 400,
    turns: [],
  });
  store.saveChat({
    id: 'kid',
    parentId: 'a',
    projectId: project.id,
    directory: root,
    title: 'Child task',
    created: 60,
    updated: 120,
    turns: [],
  });
  store.setCurrent('a');
  store.setCurrentProject(project.id);
  store.close();

  const chat = new Chat(adapter, path, dir);
  await chat.init();
  let entry = chat.snapshot().history.find((record) => record.id === 'a');
  assert.equal(entry.busy, false);
  assert.equal(entry.workingSince, null);

  const agent = chat.agents.find((record) => record.id === 'kid');
  chat.runs.set('kid', { kind: 'prompt', chat: agent, turn: { id: 'agent-turn', created: 250 } });
  entry = chat.snapshot().history.find((record) => record.id === 'a');
  assert.equal(entry.busy, true);
  assert.equal(entry.workingSince, 250);
  assert.equal(chat.snapshot().agents.find((record) => record.id === 'kid').busy, true);

  chat.runs.delete('kid');
  chat.pendingResumes.add('kid');
  entry = chat.snapshot().history.find((record) => record.id === 'a');
  assert.equal(entry.busy, true);
  assert.equal(entry.workingSince, 120);

  chat.pendingResumes.delete('kid');
  entry = chat.snapshot().history.find((record) => record.id === 'a');
  assert.equal(entry.busy, false);
  assert.equal(entry.workingSince, null);
  chat.close();
});
