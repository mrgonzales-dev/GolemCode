import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { McpService } from '../src/engine/mcp/service.mjs';
import { registerWorkflowTools } from '../src/engine/mcp/workflow.mjs';
import { parseWorkflowResult, validateWorkflowGraph } from '../src/engine/chat/workflowGraph.mjs';
import { createChatHarness } from './helpers/providerHarness.mjs';

const model = { id: 'demo', providerID: 'test' };
const node = (id, kind, x) => ({ id, kind, label: id, instruction: 'Evaluate ' + id, x, y: 100 });
const graph = {
  entryId: 'decide',
  nodes: [node('decide', 'boolean', 100), node('review', 'review', 250), node('report', 'process', 400)],
  edges: [
    { from: 'decide', to: 'review', exit: 'true' },
    { from: 'decide', to: 'report', exit: 'false' },
    { from: 'review', to: 'report', exit: 'next' },
  ],
};

async function setup(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'golem-workflow-'));
  const path = join(directory, 'chats.db');
  const harness = createChatHarness({ directory, path, ...options });
  t.after(async () => {
    harness.chat.close();
    await rm(directory, { recursive: true, force: true });
  });
  await harness.chat.init();
  await harness.chat.refresh();
  return { ...harness, directory, path, chatId: harness.chat.current.id };
}

function finish(harness, text) {
  harness.emit('text.completed', { textId: 'item', text });
  harness.emit('turn.completed', { status: 'completed' });
}

function saveGraph(chat) {
  const def = chat.store.library.save({ projectId: chat.currentProjectId, name: 'Check', expectedRevision: 0, graph });
  return { workflowId: def.id, expectedRevision: def.revision, mode: 'implement' };
}

function identity(chat, chatId, action) {
  const { run, version } = chat.workflow.view(chatId);
  return { chatId, runId: run.id, nodeId: run.nodeId, version, action };
}

test('workflow accepts only reachable acyclic graphs and final result markers for the current node', () => {
  assert.deepEqual(validateWorkflowGraph(graph), graph);
  assert.throws(
    () =>
      validateWorkflowGraph({
        ...graph,
        edges: [...graph.edges, { from: 'report', to: 'decide', exit: 'next' }],
      }),
    /loop/,
  );
  assert.throws(() => validateWorkflowGraph({ ...graph, edges: graph.edges.slice(0, 1) }), /both exits/);
  assert.throws(
    () => validateWorkflowGraph({ ...graph, nodes: [...graph.nodes, node('unused', 'process', 500)] }),
    /entry/,
  );
  assert.equal(parseWorkflowResult('boolean', 'Evidence\nWORKFLOW_TRUE'), 'true');
  assert.equal(parseWorkflowResult('boolean', 'WORKFLOW_DONE'), null);
  assert.equal(parseWorkflowResult('boolean', 'WORKFLOW_TRUE\nWORKFLOW_FALSE'), null);
  assert.equal(parseWorkflowResult('process', 'WORKFLOW_DONE\nMore text'), null);
});

for (const instanceId of ['opencode', 'codex']) {
  test(instanceId + ' workflow pauses at review, freezes edits, and queues chat until approval', async (t) => {
    const harness = await setup(t, { instanceId });
    const { chat, chatId, calls } = harness;
    const saved = saveGraph(chat);
    await chat.workflow.start({ ...saved, chatId, model, prompt: 'Check the result' });
    assert.match(calls.startTurn[0].message.text, /Current workflow node: decide/);
    finish(harness, 'Test evidence\nWORKFLOW_TRUE');
    await setImmediate();
    assert.equal(chat.workflow.view(chatId).run.phase, 'review');
    assert.equal(calls.startTurn.length, 1);
    assert.equal((await chat.send({ text: 'Queued follow-up', model, chatId, mode: 'steer' })).queued, true);
    assert.equal(calls.steer.length, 0);
    await assert.rejects(chat.workflow.start({ ...saved, chatId, model, prompt: 'Busy' }), /idle/);
    const approve = identity(chat, chatId, 'approve');
    await chat.workflow.action(approve);
    await assert.rejects(chat.workflow.action(approve), /changed/);
    await setImmediate();
    assert.match(calls.startTurn[1].message.text, /Current workflow node: report/);
    finish(harness, 'Report\nWORKFLOW_DONE');
    await setImmediate();
    assert.equal(chat.workflow.view(chatId).run.phase, 'completed');
    assert.match(calls.startTurn[2].message.text, /Queued follow-up/);
  });
}

test('streaming markers cannot advance a workflow and a retry can take the false exit', async (t) => {
  const harness = await setup(t);
  const { chat, chatId, calls } = harness;
  const saved = saveGraph(chat);
  await chat.workflow.start({ ...saved, chatId, model, prompt: 'Decide' });
  harness.emit('text.delta', { textId: 'delta', delta: 'WORKFLOW_TRUE' });
  harness.emit('turn.completed', { status: 'completed' });
  assert.equal(chat.workflow.view(chatId).run.phase, 'failed');
  await chat.workflow.action(identity(chat, chatId, 'retry'));
  finish(harness, 'No\nWORKFLOW_FALSE');
  await setImmediate();
  assert.match(calls.startTurn[2].message.text, /Current workflow node: report/);
});

test('review survives restart without dispatching another provider turn', async (t) => {
  const first = await setup(t);
  const { chat, chatId, path, directory } = first;
  const saved = saveGraph(chat);
  await chat.workflow.start({ ...saved, chatId, model, prompt: 'Review test results' });
  finish(first, 'Passed\nWORKFLOW_TRUE');
  await setImmediate();
  assert.equal(chat.workflow.view(chatId).run.phase, 'review');
  chat.close();
  const restored = createChatHarness({ path, directory });
  t.after(() => restored.chat.close());
  await restored.chat.init();
  assert.equal(restored.chat.workflow.view(chatId).run.phase, 'review');
  assert.equal(restored.calls.startTurn.length, 0);
});

test('Creation stages the selected revision and rejects later MCP writes', async (t) => {
  const mcp = new McpService();
  await mcp.start();
  t.after(() => mcp.close());
  const harness = await setup(t, { mcp });
  const { chat, chatId, calls } = harness;
  registerWorkflowTools(mcp, chat.workflow);
  const rootScope = { role: 'root', rootChatId: chatId, conversationId: chatId };
  const childScope = { ...rootScope, role: 'agent', conversationId: 'child' };
  assert.equal(mcp.toolsFor(rootScope).length, 4);
  const disabled = await mcp.callTool(0, { name: 'workflow_get' }, rootScope);
  assert.equal(disabled.result.isError, true);
  assert.match(disabled.result.content[0].text, /workflow-create/);
  assert.equal(mcp.toolsFor(rootScope).length, 4);
  assert.deepEqual(mcp.toolsFor(childScope), []);
  await chat.workflow.start({ mode: 'create', chatId, model, prompt: 'Build a workflow' });
  assert.match(calls.startTurn[0].message.text, /Author a workflow/);
  const save = (expectedRevision) =>
    mcp.callTool(
      1,
      {
        name: 'workflow_save_graph',
        arguments: { expectedRevision, graph },
      },
      rootScope,
    );
  assert.equal((await save(0)).result.isError, undefined);
  assert.equal(chat.workflow.read(chatId).graph, null);
  assert.equal((await save(0)).result.isError, true);
  const select = await mcp.callTool(
    2,
    {
      name: 'workflow_select_candidate',
      arguments: { expectedRevision: 1 },
    },
    rootScope,
  );
  assert.equal(select.result.isError, undefined);
  finish(harness, 'Candidate selected');
  await setImmediate();
  assert.equal(calls.startTurn.length, 1);
  assert.deepEqual(chat.workflow.read(chatId).draft.graph, graph);
  assert.equal((await save(2)).result.isError, true);
});

test('failed authoring preserves a saved graph and never launches execution', async (t) => {
  const mcp = new McpService();
  await mcp.start();
  t.after(() => mcp.close());
  const harness = await setup(t, { mcp });
  const { chat, chatId, calls } = harness;
  const saved = saveGraph(chat);
  await chat.workflow.start({ mode: 'create', chatId, model, prompt: 'Draft a different flow' });
  chat.workflow.tool(chatId, 'clear', { expectedRevision: 0 });
  finish(harness, 'No candidate selected');
  assert.equal(calls.startTurn.length, 1);
  assert.equal(chat.workflow.view(chatId).run.phase, 'authoring-failed');
  assert.deepEqual(chat.store.library.get(chat.currentProjectId, saved.workflowId).graph, graph);
});

test('restart marks an active node interrupted and never resumes it automatically', async (t) => {
  const first = await setup(t);
  const { chat, chatId, path, directory } = first;
  const saved = saveGraph(chat);
  await chat.workflow.start({ ...saved, chatId, model, prompt: 'Inspect status' });
  chat.interruptForClose();
  chat.close();
  const restored = createChatHarness({ path, directory });
  t.after(() => restored.chat.close());
  await restored.chat.init();
  await restored.chat.refresh();
  assert.equal(restored.chat.workflow.view(chatId).run.phase, 'interrupted');
  assert.equal(restored.calls.startTurn.length, 0);
  await restored.chat.workflow.action(identity(restored.chat, chatId, 'retry'));
  assert.equal(restored.calls.startTurn.length, 1);
});

test('provider turn identities prevent a previous node’s completion from ending its successor', async (t) => {
  const harness = await setup(t, { instanceId: 'codex' });
  const { chat, chatId, calls } = harness;
  const saved = saveGraph(chat);
  await chat.workflow.start({ ...saved, chatId, model, prompt: 'Inspect status' });
  harness.emit('text.completed', { providerTurnId: 'msg_1', textId: 'boolean', text: 'WORKFLOW_FALSE' });
  harness.emit('turn.completed', { providerTurnId: 'msg_1', status: 'completed' });
  await setImmediate();
  assert.equal(calls.startTurn.length, 2);
  harness.emit('turn.completed', { providerTurnId: 'msg_1', status: 'completed' });
  assert.equal(chat.workflow.view(chatId).run.phase, 'running');
  harness.emit('text.completed', { providerTurnId: 'msg_2', textId: 'report', text: 'Report\nWORKFLOW_DONE' });
  harness.emit('turn.completed', { providerTurnId: 'msg_2', status: 'completed' });
  assert.equal(chat.workflow.view(chatId).run.phase, 'completed');
});

test('workflow create authors graph without executing it', async (t) => {
  const mcp = new McpService();
  await mcp.start();
  t.after(() => mcp.close());
  const harness = await setup(t, { mcp });
  const { chat, chatId, calls } = harness;
  registerWorkflowTools(mcp, chat.workflow);
  await chat.workflow.start({ mode: 'create', chatId, model, prompt: 'Plan this change' });
  assert.equal(calls.startTurn.length, 1);
  assert.match(calls.startTurn[0].message.text, /Author a workflow/);
  const scope = { role: 'root', rootChatId: chatId, conversationId: chatId };
  const save = await mcp.callTool(1, { name: 'workflow_save_graph', arguments: { expectedRevision: 0, graph } }, scope);
  assert.equal(save.result.isError, undefined);
  const select = await mcp.callTool(
    2,
    { name: 'workflow_select_candidate', arguments: { expectedRevision: 1 } },
    scope,
  );
  assert.equal(select.result.isError, undefined);
  finish(harness, 'Candidate selected');
  await setImmediate();
  assert.equal(calls.startTurn.length, 1);
  assert.deepEqual(chat.workflow.read(chatId).draft.graph, graph);
  assert.equal(chat.workflow.view(chatId).run, null);
  assert.equal(chat.workflow.view(chatId).locked, false);
});

test('workflow implement runs the selected project graph', async (t) => {
  const harness = await setup(t);
  const { chat, chatId, calls } = harness;
  const saved = saveGraph(chat);
  await chat.workflow.start({ ...saved, chatId, model, prompt: 'Run it', mode: 'implement' });
  assert.equal(calls.startTurn.length, 1);
  assert.match(calls.startTurn[0].message.text, /Current workflow node: decide/);
});

test('project workflow removal rejects stale revisions', async (t) => {
  const { chat } = await setup(t);
  const { workflowId } = saveGraph(chat);
  assert.throws(
    () => chat.store.library.remove({ id: workflowId, projectId: chat.currentProjectId, expectedRevision: 0 }),
    /changed/,
  );
});
test('implementation requires an explicit project workflow', async (t) => {
  const { chat, chatId } = await setup(t);
  await assert.rejects(chat.workflow.start({ chatId, model, prompt: 'Missing', mode: 'implement' }), /workflow/i);
});
