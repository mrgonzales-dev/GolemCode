import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createSpeechEngine } from '../src/main/speech/engine.mjs';

const workerPath = fileURLToPath(new URL('./fixtures/fakeSpeechWorker.mjs', import.meta.url));

test('engine loads, transcribes, and disposes a worker', async () => {
  const engine = createSpeechEngine({ workerPath });
  try {
    await engine.load({ modelPath: 'ok-model' });
    assert.equal(await engine.transcribe(new Float32Array(6)), 'heard 6');
    await engine.load({ modelPath: 'ignored-second-load' });
    assert.equal(await engine.transcribe(Float32Array.of(1)), 'heard 1');
  } finally {
    engine.dispose();
  }
});

test('engine surfaces worker errors and recovers after a crash', async () => {
  const engine = createSpeechEngine({ workerPath });
  try {
    await assert.rejects(engine.load({ modelPath: 'fail-load' }), /fake load failed/);
    await engine.load({ modelPath: 'ok-model' });
    await assert.rejects(engine.transcribe(new Float32Array(0)), /exited/);
    await engine.load({ modelPath: 'ok-model' });
    assert.equal(await engine.transcribe(new Float32Array(2)), 'heard 2');
  } finally {
    engine.dispose();
  }
});
