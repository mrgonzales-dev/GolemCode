import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  matchSlashCommands,
  parseSlashCommand,
  parseSpawnCommand,
  parseWorkflowImplementCommand,
  parseWorkflowPlanCommand,
} from '../src/renderer/lib/slashCommands.js';

test('slash commands recognize only a complete built-in command', () => {
  assert.equal(parseSlashCommand(' /MoDeL \n'), 'model');
  assert.equal(parseSlashCommand('/compact'), 'compact');
  assert.equal(parseSlashCommand('/clear'), 'clear');
  assert.equal(parseSlashCommand('/stop'), 'stop');
  assert.equal(parseSlashCommand('/workflow-clear'), 'workflow-clear');
  for (const text of ['/', '/tmp/log.txt', '/unknown', '/model x', 'Use /model', '/stop\nplease']) {
    assert.equal(parseSlashCommand(text), null);
  }
});

test('the menu filters command names without taking over paths or prose', () => {
  assert.deepEqual(
    matchSlashCommands('/').map(({ id }) => id),
    ['model', 'clear', 'stop', 'compact', 'workflow-plan', 'workflow-implement', 'workflow-clear', 'spawn'],
  );
  assert.deepEqual(
    matchSlashCommands('/Co').map(({ id }) => id),
    ['compact'],
  );
  assert.deepEqual(
    matchSlashCommands('/workflow-').map(({ id }) => id),
    ['workflow-plan', 'workflow-implement', 'workflow-clear'],
  );
  assert.deepEqual(matchSlashCommands('/tmp/log.txt'), []);
  assert.deepEqual(matchSlashCommands('Use /model'), []);
});

test('spawn appears in the command menu and parses its query argument', () => {
  assert.deepEqual(
    matchSlashCommands('/sp').map(({ id }) => id),
    ['spawn'],
  );
  assert.deepEqual(matchSlashCommands('/spawn inspect tests'), []);
  assert.equal(parseSlashCommand('/spawn'), null);
  assert.equal(parseSlashCommand('/SPAWN inspect tests'), null);
  assert.deepEqual(parseSpawnCommand('/spawn inspect tests'), { query: 'inspect tests' });
  assert.deepEqual(parseSpawnCommand(' /spawn\n  line one\nline two '), { query: 'line one\nline two' });
  assert.deepEqual(parseSpawnCommand('/spawn'), { query: '' });
  assert.deepEqual(parseSpawnCommand('/SPAWN Mixed Case'), { query: 'Mixed Case' });
  assert.equal(parseSpawnCommand('/spawnx'), null);
  assert.equal(parseSpawnCommand('Use /spawn thing'), null);
  assert.equal(parseSpawnCommand('/model'), null);
  assert.equal(parseSpawnCommand('/spawnx thing'), null);
  assert.equal(parseSpawnCommand('/spawn-agent thing'), null);
});

test('workflow-plan parses a task and rejects near-matches', () => {
  assert.deepEqual(parseWorkflowPlanCommand('/workflow-plan planout\nstep 2'), { query: 'planout\nstep 2' });
  assert.deepEqual(parseWorkflowPlanCommand('/WORKFLOW-PLAN'), { query: '' });
  assert.equal(parseWorkflowPlanCommand('/workflow-planner x'), null);
  assert.equal(parseWorkflowPlanCommand('/workflow-planx'), null);
  assert.equal(parseWorkflowPlanCommand('Use /workflow-plan x'), null);
});

test('workflow-implement parses a task and rejects legacy /workflow', () => {
  assert.deepEqual(parseWorkflowImplementCommand('/workflow-implement Ship it'), { query: 'Ship it' });
  assert.deepEqual(parseWorkflowImplementCommand('/WORKFLOW-IMPLEMENT'), { query: '' });
  assert.equal(parseWorkflowImplementCommand('/workflow Ship it'), null);
  assert.equal(parseWorkflowImplementCommand('/workflow'), null);
  assert.equal(parseWorkflowImplementCommand('/workflow-implementation x'), null);
  assert.equal(parseWorkflowImplementCommand('Use /workflow-implement x'), null);
});
