import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { downloadSpeechModel, isSpeechModelInstalled } from '../src/main/speech/download.mjs';

const bytes = Buffer.from('small model bytes for fixture');
const digest = createHash('sha256').update(bytes).digest('hex');
const model = {
  id: 'test/model',
  revision: 'rev',
  filename: 'model.gguf',
  size: bytes.length,
  sha256: digest,
};

async function withServer(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/model`;
}

test('downloads, reports progress, and installs a verified file', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'golem-voice-dl-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const url = await withServer(t, (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/octet-stream' });
    res.end(bytes);
  });
  const progress = [];
  const path = await downloadSpeechModel({
    model,
    modelsDir: dir,
    url,
    onProgress: (value) => progress.push(value),
  });
  assert.equal(readFileSync(path).toString(), bytes.toString());
  assert.equal(isSpeechModelInstalled(dir, model), true);
  assert.equal(existsSync(path + '.part'), false);
  assert.equal(progress.at(-1).received, bytes.length);
  assert.equal(progress.at(-1).total, bytes.length);
});

test('rejects digest and size mismatch without installing or leaving .part', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'golem-voice-dl-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const url = await withServer(t, (_req, res) => res.end(bytes));
  await assert.rejects(
    downloadSpeechModel({ model: { ...model, sha256: '0'.repeat(64) }, modelsDir: dir, url }),
    /checksum|sha256/i,
  );
  assert.equal(isSpeechModelInstalled(dir, model), false);
  assert.equal(existsSync(join(dir, 'test', 'model', model.filename)), false);
  assert.equal(existsSync(join(dir, 'test', 'model', model.filename) + '.part'), false);
  await assert.rejects(
    downloadSpeechModel({ model: { ...model, size: bytes.length - 1 }, modelsDir: dir, url }),
    /size/i,
  );
});

test('pre-aborted signal rejects without writing files', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'golem-voice-dl-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    downloadSpeechModel({ model, modelsDir: dir, signal: controller.signal, url: 'http://127.0.0.1:1/never' }),
  );
  assert.equal(isSpeechModelInstalled(dir, model), false);
});
