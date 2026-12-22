import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createChatHarness } from './helpers/providerHarness.mjs';
import { RUNTIME_INSTRUCTIONS, withRuntimeInstructions } from '../src/engine/chat/runtimeInstructions.mjs';

const EXPECTED_INSTRUCTIONS =
  '<runtime_info>\nYou can embed images in your reply using Markdown image syntax with an absolute file path inside the project, for example ![screenshot](/absolute/path/screenshot.png). Only PNG, JPEG, GIF, and WebP images up to 10 MB inside the project are shown.\n</runtime_info>';

test('runtime instructions tell agents how to embed workspace images', () => {
  assert.equal(RUNTIME_INSTRUCTIONS, EXPECTED_INSTRUCTIONS);
  assert.match(RUNTIME_INSTRUCTIONS, /<runtime_info>/);
  assert.match(RUNTIME_INSTRUCTIONS, /Markdown image syntax/);
  assert.match(RUNTIME_INSTRUCTIONS, /!\[screenshot\]\(\/absolute\/path\/screenshot\.png\)/);
  for (const format of ['PNG', 'JPEG', 'GIF', 'WebP']) assert.match(RUNTIME_INSTRUCTIONS, new RegExp(format));
  assert.match(RUNTIME_INSTRUCTIONS, /10 MB/);
  assert.equal(withRuntimeInstructions('Explain this'), RUNTIME_INSTRUCTIONS + '\n\nExplain this');
  assert.equal(withRuntimeInstructions(''), RUNTIME_INSTRUCTIONS);
});

test('provider prompts carry runtime instructions without changing visible turn text', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-runtime-instructions-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const model = { providerID: 'test', id: 'demo', name: 'Demo', variants: [], images: false };
  const harness = createChatHarness({ path: join(dir, 'chats.db'), directory: dir, models: [model] });
  const { chat } = harness;
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();

  await chat.send({ text: 'Explain this', model });
  assert.equal(harness.calls.startTurn.length, 1);
  assert.equal(harness.calls.startTurn[0].message.text, withRuntimeInstructions('Explain this'));
  assert.equal(chat.current.turns[0].text, 'Explain this');

  await chat.send({ text: 'also this', model, mode: 'steer' });
  assert.equal(harness.calls.steer.length, 1);
  const steerText = harness.calls.steer[0].message.text;
  assert.ok(steerText.startsWith(RUNTIME_INSTRUCTIONS + '\n\n'));
  assert.match(steerText, /also this$/);
});
