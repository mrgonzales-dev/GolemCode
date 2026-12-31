import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  matchSlashCommands,
  parseSlashCommand,
  parseSpawnCommand,
  parseWorkflowCommand,
} from '../src/renderer/lib/slashCommands.js';

test('slash commands recognize only a complete built-in command', () => {
  assert.equal(parseSlashCommand(' /MoDeL \n'), 'model');
  assert.equal(parseSlashCommand('/compact'), 'compact');
  assert.equal(parseSlashCommand('/clear'), 'clear');
  assert.equal(parseSlashCommand('/stop'), 'stop');
  for (const text of ['/', '/tmp/log.txt', '/unknown', '/model x', 'Use /model', '/stop\nplease']) {
    assert.equal(parseSlashCommand(text), null);
  }
});

test('the menu filters command names without taking over paths or prose', () => {
  assert.deepEqual(
    matchSlashCommands('/').map(({ id }) => id),
    ['model', 'clear', 'stop', 'compact', 'workflow', 'spawn'],
  );
  assert.deepEqual(
    matchSlashCommands('/Co').map(({ id }) => id),
    ['compact'],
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

test('Workflow parses a task while preserving its case and line breaks', () => {
  assert.deepEqual(parseWorkflowCommand('/Workflow Check logs\nThen report'), { query: 'Check logs\nThen report' });
  assert.deepEqual(parseWorkflowCommand('/workflow'), { query: '' });
  assert.equal(parseWorkflowCommand('Use /workflow later'), null);
  assert.equal(parseWorkflowCommand('/workflow-old test'), null);
});
