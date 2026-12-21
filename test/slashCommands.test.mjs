import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchSlashCommands, parseSlashCommand } from '../src/renderer/lib/slashCommands.js';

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
    ['model', 'clear', 'stop', 'compact'],
  );
  assert.deepEqual(
    matchSlashCommands('/Co').map(({ id }) => id),
    ['compact'],
  );
  assert.deepEqual(matchSlashCommands('/tmp/log.txt'), []);
  assert.deepEqual(matchSlashCommands('Use /model'), []);
});
