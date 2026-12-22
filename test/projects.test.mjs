import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Chat } from '../src/engine/chat/index.mjs';
import { Store } from '../src/engine/storage/index.mjs';
import { createProviderHarness } from './helpers/providerHarness.mjs';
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
  const harness = createProviderHarness({
    models: [{ ...model, name: 'Demo', variants: [], images: false }],
  });
  const calls = {
    get creates() {
      return harness.calls.openThread;
    },
    get prompts() {
      return harness.calls.startTurn.map((input) => [
        input.nativeThreadId,
        {
          text: input.message.text,
          ...(input.message.files?.length ? { files: input.message.files } : {}),
        },
      ]);
    },
    selects: [],
    get stops() {
      return harness.calls.stop;
    },
  };
  return {
    adapter: harness.registry,
    registry: harness.registry,
    harness,
    calls,
    emit(type, data = {}) {
      if (type === 'session.execution.succeeded') {
        harness.emit('turn.completed', { status: 'completed' }, data);
      }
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
  await waitReady(chat);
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

test('deleting a project removes native provider threads for chats and agents best effort', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-chat-projects-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const harness = projectAdapter();
  const chat = new Chat(harness.adapter, join(dir, 'chats.db'), dir);
  await chat.init();
  await chat.refresh();
  const projectId = chat.snapshot().currentProjectId;
  chat.setAgentPoke({ enabled: false, autoStart: false });
  await chat.send({ text: 'root work', model });
  harness.emit('session.execution.succeeded');
  await chat.spawnAgent({ query: 'agent work', model });
  harness.emit('session.execution.succeeded');
  harness.harness.state.removeThreadError = new Error('remove failed');
  const removed = chat.deleteProject(projectId, { force: true });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(removed.deletedChatIds.length, 2);
  assert.deepEqual(harness.harness.calls.removeThread.map((input) => input.nativeThreadId).sort(), [
    'forked-1',
    'native',
  ]);
  assert.deepEqual(chat.snapshot().agents, []);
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

async function waitReady(chat) {
  for (let index = 0; index < 100 && chat.snapshot().connection !== 'ready'; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

test('startup registers the active draft and newChat reuses one draft per project', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-chat-projects-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const other = join(dir, 'other');
  await mkdir(other);
  const { adapter } = projectAdapter();
  const chat = new Chat(adapter, join(dir, 'chats.db'), dir);
  await chat.init();
  const initial = chat.snapshot();
  assert.equal(initial.drafts.length, 1);
  assert.equal(initial.drafts[0].id, initial.current.id);
  assert.equal(initial.drafts[0].projectId, initial.currentProjectId);
  const firstProjectId = initial.currentProjectId;

  chat.newChat(firstProjectId);
  assert.equal(chat.snapshot().current.id, initial.current.id);
  chat.newChat(firstProjectId);
  assert.equal(chat.snapshot().current.id, initial.current.id);

  const created = chat.createProject({ workspaceRoot: other });
  chat.newChat(created.project.id);
  const afterOther = chat.snapshot();
  assert.equal(afterOther.current.projectId, created.project.id);
  assert.notEqual(afterOther.current.id, initial.current.id);
  assert.equal(afterOther.drafts.length, 2);
  assert.equal(afterOther.drafts.find((draft) => draft.id === afterOther.current.id).projectId, created.project.id);

  chat.newChat(firstProjectId);
  assert.equal(chat.snapshot().current.id, initial.current.id);
  chat.open(afterOther.current.id);
  assert.equal(chat.snapshot().current.id, afterOther.current.id);
  assert.equal(chat.snapshot().currentProjectId, created.project.id);
  chat.close();
});

test('sending from a draft promotes it into history and removes the draft row', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-chat-projects-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { adapter, emit } = projectAdapter();
  const chat = new Chat(adapter, join(dir, 'chats.db'), dir);
  await chat.init();
  await chat.refresh();
  const draftId = chat.snapshot().current.id;
  assert.equal(
    chat.snapshot().drafts.some((draft) => draft.id === draftId),
    true,
  );
  await chat.send({ text: 'hello', model });
  emit('session.execution.succeeded');
  const snapshot = chat.snapshot();
  assert.equal(snapshot.current.id, draftId);
  assert.equal(
    snapshot.history.some((chatRecord) => chatRecord.id === draftId),
    true,
  );
  assert.equal(
    snapshot.drafts.some((draft) => draft.id === draftId),
    false,
  );
  assert.equal(snapshot.current.turns[0].status, 'completed');
  chat.close();
});

test('openProject opens latest persisted chat when present and otherwise reuses its draft', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-chat-projects-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const work = join(dir, 'work');
  const empty = join(dir, 'empty');
  await mkdir(work);
  await mkdir(empty);
  const { adapter, emit } = projectAdapter();
  const chat = new Chat(adapter, join(dir, 'chats.db'), dir);
  await chat.init();
  await chat.refresh();
  const workProject = chat.createProject({ workspaceRoot: work }).project;
  chat.newChat(workProject.id);
  await waitReady(chat);
  await chat.send({ text: 'first', model });
  emit('session.execution.succeeded');
  const firstChatId = chat.snapshot().current.id;
  chat.newChat(workProject.id);
  await chat.send({ text: 'second', model });
  emit('session.execution.succeeded');
  const secondChatId = chat.snapshot().current.id;
  assert.notEqual(firstChatId, secondChatId);
  chat.newChat(workProject.id);
  const draft = chat.snapshot().current.id;
  assert.notEqual(draft, secondChatId);

  chat.openProject(workProject.id);
  assert.equal(chat.snapshot().current.id, secondChatId);
  assert.equal(
    chat.snapshot().drafts.some((entry) => entry.id === draft),
    true,
  );

  const emptyProject = chat.createProject({ workspaceRoot: empty }).project;
  chat.openProject(emptyProject.id);
  const snapshot = chat.snapshot();
  assert.equal(snapshot.current.projectId, emptyProject.id);
  assert.equal(snapshot.current.id, snapshot.drafts.find((entry) => entry.projectId === emptyProject.id).id);
  chat.close();
});

test('removing the current persisted chat activates an existing draft or registers a new one', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-chat-projects-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { adapter, emit } = projectAdapter();
  const chat = new Chat(adapter, join(dir, 'chats.db'), dir);
  await chat.init();
  await chat.refresh();
  const projectId = chat.snapshot().currentProjectId;
  await chat.send({ text: 'persist me', model });
  emit('session.execution.succeeded');
  const persistedId = chat.snapshot().current.id;
  chat.newChat(projectId);
  const draftId = chat.snapshot().current.id;
  chat.open(persistedId);
  chat.remove(persistedId);
  assert.equal(chat.snapshot().current.id, draftId);
  assert.equal(chat.snapshot().currentProjectId, projectId);
  assert.equal(chat.snapshot().history.length, 0);
  assert.equal(
    chat.snapshot().drafts.some((draft) => draft.id === draftId),
    true,
  );

  await chat.send({ text: 'persist again', model });
  emit('session.execution.succeeded');
  const secondPersistedId = chat.snapshot().current.id;
  assert.equal(chat.snapshot().drafts.length, 0);
  chat.remove(secondPersistedId);
  const snapshot = chat.snapshot();
  assert.equal(snapshot.history.length, 0);
  assert.equal(snapshot.drafts.length, 1);
  assert.equal(snapshot.current.id, snapshot.drafts[0].id);
  assert.equal(snapshot.current.projectId, projectId);
  chat.close();
});

test('deleting the current project falls back to a persisted chat or registered draft and cleans drafts', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-chat-projects-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const later = join(dir, 'later');
  await mkdir(later);
  const { adapter, emit } = projectAdapter();
  const chat = new Chat(adapter, join(dir, 'chats.db'), dir);
  await chat.init();
  await chat.refresh();
  const firstProjectId = chat.snapshot().currentProjectId;
  await chat.send({ text: 'first project chat', model });
  emit('session.execution.succeeded');
  chat.newChat(firstProjectId);
  const firstDraftId = chat.snapshot().current.id;
  assert.equal(
    chat.snapshot().drafts.some((draft) => draft.id === firstDraftId),
    true,
  );

  const laterProject = chat.createProject({ workspaceRoot: later }).project;
  chat.newChat(laterProject.id);
  await waitReady(chat);
  await chat.send({ text: 'later project chat', model });
  emit('session.execution.succeeded');
  const laterChatId = chat.snapshot().current.id;

  chat.newChat(firstProjectId);
  const removed = chat.deleteProject(firstProjectId, { force: true });
  assert.equal(removed.deletedChatIds.length, 1);
  const snapshot = chat.snapshot();
  assert.equal(
    snapshot.projects.some((project) => project.id === firstProjectId),
    false,
  );
  assert.equal(snapshot.currentProjectId, laterProject.id);
  assert.equal(snapshot.current.id, laterChatId);
  assert.equal(
    snapshot.drafts.some((draft) => draft.projectId === firstProjectId),
    false,
  );

  chat.newChat(laterProject.id);
  const laterDraftId = chat.snapshot().current.id;
  assert.equal(
    chat.snapshot().drafts.some((draft) => draft.id === laterDraftId),
    true,
  );
  chat.deleteProject(laterProject.id, { force: true });
  const finalSnapshot = chat.snapshot();
  assert.equal(finalSnapshot.projects.length, 1);
  assert.equal(finalSnapshot.drafts.length, 1);
  assert.equal(finalSnapshot.current.id, finalSnapshot.drafts[0].id);
  assert.equal(finalSnapshot.current.projectId, finalSnapshot.projects[0].id);
  chat.close();
});

test('hydrate registers a startup blank as the current project draft and preserves persisted current', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-chat-projects-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const first = new Chat(projectAdapter().adapter, path, dir);
  await first.init();
  first.close();

  const second = new Chat(projectAdapter().adapter, path, dir);
  await second.init();
  const blankSnapshot = second.snapshot();
  assert.equal(blankSnapshot.history.length, 0);
  assert.equal(blankSnapshot.drafts.length, 1);
  assert.equal(blankSnapshot.current.id, blankSnapshot.drafts[0].id);
  assert.equal(blankSnapshot.current.projectId, blankSnapshot.drafts[0].projectId);
  await second.refresh();
  const secondAdapter = projectAdapter();
  second.registry = secondAdapter.adapter;
  await second.send({ text: 'persisted', model });
  secondAdapter.emit('session.execution.succeeded');
  const persistedId = second.snapshot().current.id;
  second.close();

  const third = new Chat(projectAdapter().adapter, path, dir);
  await third.init();
  const persistedSnapshot = third.snapshot();
  assert.equal(persistedSnapshot.current.id, persistedId);
  assert.equal(
    persistedSnapshot.history.some((chatRecord) => chatRecord.id === persistedId),
    true,
  );
  assert.equal(persistedSnapshot.drafts.length, 0);
  third.close();
});

test('newChat stays available while another conversation is running', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-chat-projects-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const harness = projectAdapter();
  const chat = new Chat(harness.adapter, join(dir, 'chats.db'), dir);
  await chat.init();
  await chat.refresh();
  const projectId = chat.snapshot().currentProjectId;
  await chat.send({ text: 'background work', model });
  const activeId = chat.snapshot().current.id;
  chat.newChat(projectId);
  assert.notEqual(chat.snapshot().current.id, activeId);
  assert.equal(chat.snapshot().busy, false);
  assert.equal(chat.runs.has(activeId), true);
  chat.open(activeId);
  assert.equal(chat.snapshot().current.id, activeId);
  assert.equal(chat.snapshot().busy, true);
  chat.close();
});

test('changing model or permission on a draft does not persist it into history', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-chat-projects-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const chat = new Chat(projectAdapter().adapter, path, dir);
  await chat.init();
  await chat.refresh();
  const draftId = chat.snapshot().current.id;
  chat.pick(model);
  await chat.setPermission('supervised');
  assert.equal(chat.snapshot().current.id, draftId);
  chat.close();

  const raw = new Store(path);
  assert.equal(raw.load().records.length, 0);
  raw.close();

  const reopened = new Chat(projectAdapter().adapter, path, dir);
  await reopened.init();
  const snapshot = reopened.snapshot();
  assert.equal(snapshot.history.length, 0);
  assert.equal(snapshot.drafts.length, 1);
  assert.equal(snapshot.current.id, snapshot.drafts[0].id);
  reopened.close();
});

test('hydrate turns stale persisted New chat rows into drafts and removes history rows', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-chat-projects-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const store = new Store(path);
  const project = {
    id: crypto.randomUUID(),
    title: 'Work',
    workspaceRoot: dir,
    created: 1,
    updated: 1,
  };
  store.saveProject(project);
  store.saveChat({
    id: 'stale-draft',
    projectId: project.id,
    directory: dir,
    title: 'New chat',
    updated: 5,
    turns: [],
  });
  store.setCurrent('stale-draft');
  store.setCurrentProject(project.id);
  store.close();

  const chat = new Chat(projectAdapter().adapter, path, dir);
  await chat.init();
  const snapshot = chat.snapshot();
  assert.equal(snapshot.history.length, 0);
  assert.equal(snapshot.drafts.length, 1);
  assert.equal(snapshot.drafts[0].id, 'stale-draft');
  assert.equal(snapshot.current.id, 'stale-draft');
  const check = new Store(path);
  assert.equal(check.load().records.length, 0);
  check.close();
  chat.close();
});

test('removing a draft deletes any backing chat row', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-chat-projects-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const chat = new Chat(projectAdapter().adapter, path, dir);
  await chat.init();
  const draftId = chat.snapshot().current.id;
  chat.store.saveChat(chat.current);
  chat.remove(draftId);
  assert.notEqual(chat.snapshot().current.id, draftId);
  const check = new Store(path);
  assert.equal(check.load().records.length, 0);
  check.close();
  assert.equal(chat.snapshot().drafts.length, 1);
  assert.notEqual(chat.snapshot().drafts[0].id, draftId);
  chat.close();
});
