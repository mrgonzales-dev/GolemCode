import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChatHarness } from './helpers/providerHarness.mjs';
import { workflowArgument, workflowChoices } from '../src/renderer/lib/workflowCommand.js';

test('quoted workflow names and picker', () => {
  const list = [{ id: 'x', name: 'Release check' }];
  assert.equal(workflowChoices('/workflow-implement rel', list)[0].label, 'Release check');
  assert.deepEqual(workflowArgument('"Release check" ship\nnow'), { name: 'Release check', prompt: 'ship\nnow' });
  assert.equal(workflowChoices('/workflow-implement "Release check" ', list), null);
});
test('project library pins the reviewed graph across rename and deletion', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'catalog-'));
  const { chat } = createChatHarness({ directory, path: join(directory, 'chats.db') });
  t.after(() => {
    chat.close();
    rmSync(directory, { recursive: true, force: true });
  });
  await chat.init();
  await chat.refresh();
  const projectId = chat.currentProjectId,
    chatId = chat.current.id;
  const graph = {
    entryId: 'a',
    nodes: [{ id: 'a', kind: 'review', label: 'Review', instruction: 'Inspect', x: 100, y: 100 }],
    edges: [],
  };
  const lib = chat.store.library;
  const input = { projectId, name: 'Release check', graph, expectedRevision: 0 };
  const def = lib.save(input);
  const other = lib.save({ ...input, name: 'Release check 2' });
  assert.throws(() => lib.save({ ...input, name: 'RELEASE CHECK' }));
  const start = {
    chatId,
    workflowId: def.id,
    expectedRevision: 1,
    mode: 'implement',
    prompt: 'test',
    model: { id: 'demo', providerID: 'test' },
  };
  await chat.workflow.start(start);
  lib.save({ ...input, id: def.id, expectedRevision: 1, name: 'Changed' });
  assert.throws(() => lib.remove({ projectId, id: def.id, expectedRevision: 1 }));
  assert.throws(() => lib.remove({ projectId: 'different', id: def.id, expectedRevision: 2 }));
  assert.equal(lib.get(projectId, def.id).revision, 2);
  lib.remove({ projectId, id: def.id, expectedRevision: 2 });
  assert.deepEqual(lib.get(projectId, other.id), other);
  assert.deepEqual(chat.workflow.read(chatId).run.graph, def.graph);
  const { run, version } = chat.workflow.view(chatId);
  assert.equal(run.workflowName, 'Release check');
  assert.equal(run.phase, 'review');
  await chat.workflow.action({ chatId, runId: run.id, nodeId: 'a', version, action: 'approve' });
  assert.equal(chat.workflow.view(chatId).run.phase, 'completed');
  await assert.rejects(chat.workflow.start(start));
});

test('reselecting a name keeps the task and line breaks', async () => {
  const { replaceWorkflowName } = await import('../src/renderer/lib/workflowCommand.js');
  assert.equal(
    replaceWorkflowName('/workflow-implement "Old check" task\nnotes', 'New check'),
    '/workflow-implement "New check" task\nnotes',
  );
});

test('v12 imports duplicate names once and preserves a pending review', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const { MIGRATIONS } = await import('../src/engine/storage/migrations.mjs');
  const { Store } = await import('../src/engine/storage/store.mjs');
  const directory = mkdtempSync(join(tmpdir(), 'workflow-upgrade-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'db');
  const db = new DatabaseSync(path);
  for (const step of MIGRATIONS.slice(0, 12)) typeof step === 'function' ? step(db) : db.exec(step);
  db.exec(
    "PRAGMA user_version=12; INSERT INTO projects(id,title,workspace_root,created,updated) VALUES('project','Sample','/example',1,1)",
  );
  const graph = {
    entryId: 'a',
    nodes: [{ id: 'a', label: 'Review', kind: 'review', instruction: 'Inspect', x: 1, y: 1 }],
    edges: [],
  };
  for (const id of ['one', 'two']) {
    db.prepare(
      "INSERT INTO chats(id,title,directory,project_id,updated) VALUES(?,'Release','/example','project',1)",
    ).run(id);
    db.prepare('INSERT INTO thread_workflows VALUES(?,4,?)').run(
      id,
      JSON.stringify({ graph, run: { graph, phase: 'review', nodeId: 'a' } }),
    );
  }
  db.close();
  let store = new Store(path);
  assert.deepEqual(
    store.library.list('project').map((x) => x.name),
    ['Release', 'Release 2'],
  );
  const { run, version } = store.getWorkflow('one');
  assert.equal(version, 4);
  assert.equal(run.phase, 'review');
  assert.equal(run.workflowName, 'Release');
  store.db.exec("DELETE FROM chats WHERE id='one'");
  store.close();
  store = new Store(path);
  assert.equal(store.library.list('project').length, 2);
  assert.deepEqual(store.library.get('project', run.workflowId).graph, graph);
  store.close();
});

test('two threads pin independent revisions, scoped to the project', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'workflow-projects-'));
  const { chat } = createChatHarness({ directory, path: join(directory, 'db') });
  t.after(() => {
    chat.close();
    rmSync(directory, { recursive: true, force: true });
  });
  await chat.init();
  await chat.refresh();
  const projectId = chat.currentProjectId;
  const first = chat.current.id;
  const graph = {
    entryId: 'a',
    nodes: [{ id: 'a', label: 'Review', kind: 'review', instruction: 'Inspect', x: 1, y: 1 }],
    edges: [],
  };
  const lib = chat.store.library;
  const input = { projectId, name: 'Weekly review', expectedRevision: 0, graph };
  const def = lib.save(input);
  const model = { id: 'demo', providerID: 'test' };
  const start = { mode: 'implement', workflowId: def.id, expectedRevision: 1, prompt: 'Check', model };
  await chat.workflow.start({ ...start, chatId: first });
  chat.newChat(projectId);
  const second = chat.current.id;
  assert.notEqual(first, second);
  lib.save({ ...input, id: def.id, expectedRevision: 1, name: 'Updated review' });
  await assert.rejects(chat.workflow.start({ ...start, chatId: second }), /changed/);
  await chat.workflow.start({ ...start, chatId: second, expectedRevision: 2 });
  assert.equal(chat.workflow.view(first).run.workflowName, 'Weekly review');
  assert.equal(chat.workflow.view(second).run.workflowName, 'Updated review');
  const { run, version } = chat.workflow.view(first);
  const action = { chatId: first, runId: run.id, nodeId: 'a', version, action: 'approve' };
  await chat.workflow.action(action);
  await assert.rejects(chat.workflow.action(action), /changed/);
  assert.equal(chat.workflow.view(second).run.phase, 'review');
  const other = chat.createProject({ workspaceRoot: mkdtempSync(join(directory, 'other')) }).project;
  assert.throws(() => lib.get(other.id, def.id));
  assert.notEqual(lib.save({ ...input, projectId: other.id }).id, def.id);
});

test('workflow implementation offers only existing workflows in chat', () => {
  assert.deepEqual(workflowChoices('/workflow-implement ', []), []);
  assert.deepEqual(workflowChoices('/workflow-implement Missing', [{ id: 'x', name: 'Smoke test' }]), []);
});
