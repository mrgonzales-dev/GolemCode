import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentHandoffPrompt, agentPokePrompt, buildAgentHandoff, buildAgentPoke } from '../src/engine/chat/handoff.mjs';

const makeAgent = () => ({
  id: 'agent-1',
  title: 'Inspect tests',
  turns: [
    {
      id: 't1',
      text: 'Inspect the tests and report failures',
      status: 'completed',
      attachments: ['notes.txt'],
      created: 1,
      finished: 10,
      items: [
        { id: 'r1', kind: 'reasoning', text: 'private reasoning' },
        { id: 'x1', kind: 'text', text: 'Found two failing tests.' },
        {
          id: 'tool1',
          kind: 'tool',
          name: 'bash',
          status: 'completed',
          input: { command: 'npm test' },
          output: 'test output',
        },
        { id: 'perm1', kind: 'permission', name: 'shell', resources: ['npm test'], status: 'pending' },
      ],
    },
    {
      id: 't2',
      text: 'Fix the first failure',
      status: 'completed',
      attachments: [],
      created: 20,
      finished: 30,
      items: [
        { id: 's1', kind: 'steer', text: 'also check docs', status: 'delivered' },
        { id: 'x2', kind: 'text', text: 'Fixed parser test and verified suite.' },
        { id: 'tool2', kind: 'tool', name: 'edit', status: 'completed', input: { path: 'a.js' } },
        { id: 'form1', kind: 'form', name: 'Choose target', status: 'pending' },
      ],
    },
  ],
});

test('buildAgentHandoff includes all turns, tools, requests, follow-ups, and excludes reasoning', () => {
  const takeover = buildAgentHandoff(makeAgent(), { mode: 'takeover', status: 'stopped' });
  assert.match(takeover, /^Handoff from GolemCode agent "Inspect tests" \(agent ID: agent-1\)\./);
  assert.match(takeover, /The user stopped this agent to take over its work in the main thread\./);
  assert.match(takeover, /Original task:\nInspect the tests and report failures/);
  assert.match(takeover, /Attachments: notes\.txt/);
  assert.match(takeover, /--- Turn 1 · completed ---/);
  assert.match(takeover, /Task: Inspect the tests and report failures/);
  assert.match(takeover, /Found two failing tests\./);
  assert.match(takeover, /- bash \[completed\]/);
  assert.match(takeover, /Input: \{"command":"npm test"\}/);
  assert.match(takeover, /Output: test output/);
  assert.match(takeover, /- Permission request \[pending\]: shell/);
  assert.match(takeover, /--- Turn 2 · completed ---/);
  assert.match(takeover, /Task: Fix the first failure/);
  assert.match(takeover, /Follow-ups:\n- delivered: also check docs/);
  assert.match(takeover, /Fixed parser test and verified suite\./);
  assert.match(takeover, /- edit \[completed\]/);
  assert.match(takeover, /- Question \[pending\]: Choose target/);
  assert.match(
    takeover,
    /Continue this task in the main thread\. Verify the workspace and tool state as needed\. The agent has been stopped and will not continue\./,
  );
  assert.equal(takeover.includes('private reasoning'), false);

  const finished = buildAgentHandoff(makeAgent(), { mode: 'handoff', status: 'idle' });
  assert.match(
    finished,
    /This agent has finished and is no longer running\. Its context is being handed to the main thread\./,
  );
  assert.match(
    finished,
    /Use this context and output in the main thread\. The agent remains available in the Agents card for reference\. Continue any remaining work as appropriate\./,
  );
  const failed = buildAgentHandoff(makeAgent(), { mode: 'handoff', status: 'failed' });
  assert.match(failed, /This agent failed and is no longer running\./);
  const stopped = buildAgentHandoff(makeAgent(), { mode: 'handoff', status: 'stopped' });
  assert.match(stopped, /This agent was stopped and is no longer running\./);
});

test('agentHandoffPrompt returns status-aware concise main-thread prompts', () => {
  const agent = { title: 'Inspect tests' };
  assert.equal(
    agentHandoffPrompt(agent, { mode: 'takeover', status: 'stopped' }),
    'Take over from agent "Inspect tests".',
  );
  assert.equal(
    agentHandoffPrompt(agent, { mode: 'handoff', status: 'idle' }),
    'Agent "Inspect tests" has finished. Review and continue from its handoff.',
  );
  assert.equal(
    agentHandoffPrompt(agent, { mode: 'handoff', status: 'failed' }),
    'Agent "Inspect tests" failed. Review its handoff and recover the work.',
  );
  assert.equal(
    agentHandoffPrompt(agent, { mode: 'handoff', status: 'stopped' }),
    'Agent "Inspect tests" stopped. Review its handoff and continue the work.',
  );
  assert.equal(
    agentHandoffPrompt(agent, { mode: 'handoff', status: 'interrupted' }),
    'Agent "Inspect tests" stopped. Review its handoff and continue the work.',
  );
});

test('buildAgentHandoff clips tool output and stays bounded while preserving latest work and directive', () => {
  const agent = makeAgent();
  agent.turns[0].items.push({
    id: 'huge',
    kind: 'tool',
    name: 'read',
    status: 'completed',
    input: { path: 'big' },
    output: 'x'.repeat(5000),
  });
  const normal = buildAgentHandoff(agent, { mode: 'handoff', status: 'idle' });
  assert.ok(normal.length < 10000);
  assert.match(normal, /…/);
  const bounded = buildAgentHandoff(agent, { mode: 'handoff', status: 'idle', maxChars: 900 });
  assert.ok(bounded.length <= 900);
  assert.match(bounded, /Handoff from GolemCode agent "Inspect tests"/);
  assert.match(bounded, /Fixed parser test and verified suite\./);
  assert.match(bounded, /Use this context and output in the main thread\./);
  assert.match(bounded, /earlier context omitted/);
});

test('buildAgentPoke summarizes latest work, clips result, and excludes reasoning', () => {
  const poke = buildAgentPoke(makeAgent());
  assert.match(poke, /^Background agent poke from "Inspect tests" \(agent ID: agent-1\)\./);
  assert.match(poke, /The agent finished in the background and remains available in the Agents card \(not deleted\)\./);
  assert.match(poke, /Original task:\nInspect the tests and report failures/);
  assert.match(poke, /Latest task:\nFix the first failure/);
  assert.match(poke, /What it did:\nFixed parser test and verified suite\./);
  assert.match(poke, /Tools used: bash, edit/);
  assert.match(poke, /Use this update in the main thread\./);
  assert.equal(poke.includes('private reasoning'), false);
  assert.equal(agentPokePrompt(makeAgent()), 'Agent "Inspect tests" finished in the background.');

  const agent = makeAgent();
  agent.turns[1].items = [{ id: 'y', kind: 'text', text: 'y'.repeat(5000) }];
  const clipped = buildAgentPoke(agent);
  assert.ok(clipped.length <= 6000);
  assert.match(clipped, /y+…/);
});
