import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readToolImage } from '../src/main/toolImages.mjs';
import { MAX_WORKSPACE_IMAGE_BYTES } from '../src/main/workspaceImages.mjs';

test('tool previews use the completed read in the requested turn and its thread directory', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'golem-tool-images-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const directory = join(temp, 'project');
  const external = join(temp, 'editor shot.png');
  const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  await mkdir(directory);
  await writeFile(external, png);
  await writeFile(join(directory, 'relative.PNG'), png);
  await writeFile(join(directory, 'fake.png'), 'plain text');
  await writeFile(join(directory, 'large.png'), png);
  await truncate(join(directory, 'large.png'), MAX_WORKSPACE_IMAGE_BYTES + 1);
  await mkdir(join(directory, 'folder.png'));

  const read = (id, path, extra) => ({
    id,
    kind: 'tool',
    name: 'read',
    status: 'completed',
    input: { filePath: path },
    ...extra,
  });
  const items = [
    read('absolute', external),
    read('relative', 'relative.PNG'),
    read('pending', external, { status: 'running' }),
    read('failed', external, { status: 'failed' }),
    read('write', external, { name: 'write' }),
    read('fake', 'fake.png'),
    read('large', 'large.png'),
    read('directory', 'folder.png'),
  ];
  const record = { directory, turns: [{ id: 'turn', items }] };
  const chat = {
    agentById: (id) => (id === 'agent' ? record : undefined),
    targetRecord: (id) => {
      assert.equal(id, 'thread');
      return record;
    },
  };
  const load = (itemId, extra) => readToolImage(chat, { chatId: 'thread', turnId: 'turn', itemId, ...extra });

  assert.deepEqual(await load('absolute'), { name: 'editor shot.png', mime: 'image/png', bytes: png });
  assert.deepEqual(await load('relative', { chatId: 'agent', path: external }), {
    name: 'relative.PNG',
    mime: 'image/png',
    bytes: png,
  });
  assert.equal(await load('absolute', { turnId: 'different-turn' }), null);
  for (const id of ['pending', 'failed', 'write', 'unknown', 'fake', 'large', 'directory']) {
    assert.equal(await load(id, { path: external }), null, id);
  }
});
