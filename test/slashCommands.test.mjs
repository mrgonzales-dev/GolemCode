import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchSlashCommands, parseSlashCommand, parseSpawnCommand } from '../src/renderer/lib/slashCommands.js';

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
    ['model', 'clear', 'stop', 'compact', 'spawn-agent'],
  );
  assert.deepEqual(
    matchSlashCommands('/Co').map(({ id }) => id),
    ['compact'],
  );
  assert.deepEqual(matchSlashCommands('/tmp/log.txt'), []);
  assert.deepEqual(matchSlashCommands('Use /model'), []);
});

test('spawn-agent appears in the command menu and parses its query argument', () => {
  assert.deepEqual(
    matchSlashCommands('/sp').map(({ id }) => id),
    ['spawn-agent'],
  );
  assert.deepEqual(matchSlashCommands('/spawn-agent inspect tests'), []);
  assert.equal(parseSlashCommand('/spawn-agent'), null);
  assert.equal(parseSlashCommand('/SPAWN-AGENT inspect tests'), null);
  assert.deepEqual(parseSpawnCommand('/spawn-agent inspect tests'), { query: 'inspect tests' });
  assert.deepEqual(parseSpawnCommand(' /spawn-agent\n  line one\nline two '), { query: 'line one\nline two' });
  assert.deepEqual(parseSpawnCommand('/spawn-agent'), { query: '' });
  assert.deepEqual(parseSpawnCommand('/Spawn-Agent Mixed Case'), { query: 'Mixed Case' });
  assert.equal(parseSpawnCommand('/spawn-agentx'), null);
  assert.equal(parseSpawnCommand('Use /spawn-agent thing'), null);
  assert.equal(parseSpawnCommand('/model'), null);
  assert.equal(parseSpawnCommand('/spawn-agentx thing'), null);
});
