import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_SPEECH_MODEL_ID, getSpeechModel, resolveSpeechModelPath } from '../src/main/speech/catalog.mjs';
import { readVoiceSettings } from '../src/main/speech/settings.mjs';
import { SpeechService } from '../src/main/speech/service.mjs';
import { encodeSpeechPcm16, MAX_DICTATION_SAMPLES } from '../src/shared/speech.js';

const CANARY = 'handy-computer/canary-180m-flash-gguf';

function installSparse(modelsDir, model) {
  const path = resolveSpeechModelPath(modelsDir, model);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '');
  truncateSync(path, model.size);
}

function fakeEngine() {
  const calls = { loads: [], transcripts: [], disposed: 0 };
  return {
    calls,
    async load(input) {
      calls.loads.push(input);
    },
    async transcribe(samples) {
      calls.transcripts.push(samples.length);
      return `text ${samples.length}`;
    },
    dispose() {
      calls.disposed += 1;
    },
  };
}

function setup(t, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'golem-speech-service-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const modelsDir = join(dir, 'models');
  const settingsPath = join(dir, 'voice.json');
  const engine = fakeEngine();
  const changes = [];
  const service = new SpeechService({
    modelsDir,
    settingsPath,
    engine,
    onChange: (status) => changes.push(status),
    ...overrides,
  });
  service.init();
  return { dir, modelsDir, settingsPath, engine, changes, service };
}

test('status defaults, update persistence, validation, and install detection', (t) => {
  const { modelsDir, settingsPath, service } = setup(t);
  const initial = service.status();
  assert.equal(initial.enabled, true);
  assert.equal(initial.modelId, DEFAULT_SPEECH_MODEL_ID);
  assert.equal(initial.models.length, 3);
  assert.ok(initial.models.every((model) => model.installed === false));
  installSparse(modelsDir, getSpeechModel(CANARY));
  const updated = service.update({ enabled: false, modelId: CANARY });
  assert.equal(updated.enabled, false);
  assert.equal(updated.modelId, CANARY);
  assert.equal(updated.models.find((model) => model.id === CANARY).installed, true);
  assert.deepEqual(readVoiceSettings(settingsPath), { enabled: false, modelId: CANARY });
  assert.throws(() => service.update({ modelId: 'bad/id' }), /Unknown speech model/);
  assert.throws(() => service.update({ enabled: 'yes' }), /enabled/);
});

test('download state, progress, cancel, and completion update status and install', async (t) => {
  let progressHandler;
  let resolveDownload;
  let aborted = false;
  let downloadStarted = 0;
  const download = ({ signal, onProgress }) =>
    new Promise((resolve, reject) => {
      downloadStarted += 1;
      progressHandler = onProgress;
      signal.addEventListener('abort', () => {
        aborted = true;
        reject(new Error('aborted'));
      });
      resolveDownload = resolve;
    });
  const { modelsDir, service, changes } = setup(t, {
    download,
    progressIntervalMs: 0,
  });
  const model = getSpeechModel(CANARY);
  const first = service.startDownload(CANARY);
  assert.equal(first.download.modelId, CANARY);
  assert.equal(first.download.total, model.size);
  progressHandler({ received: 100, total: model.size });
  assert.equal(service.status().download.received, 100);
  service.cancelDownload();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(aborted, true);
  assert.equal(service.status().download, null);
  assert.equal(downloadStarted, 1);

  const second = service.startDownload(CANARY);
  assert.equal(second.download.received, 0);
  installSparse(modelsDir, model);
  resolveDownload(resolveSpeechModelPath(modelsDir, model));
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(service.status().download, null);
  assert.equal(service.status().models.find((entry) => entry.id === CANARY).installed, true);
  assert.ok(changes.some((status) => status.download?.modelId === CANARY));
});

test('transcribe validates input, requires installed model, returns text, and disposes idle worker', async (t) => {
  const downloads = [];
  const download = (input) => {
    downloads.push(input);
    return new Promise(() => {});
  };
  const { modelsDir, service, engine, changes } = setup(t, {
    download,
    idleUnloadMs: 5,
  });
  const samples = encodeSpeechPcm16(Float32Array.of(0.1, -0.1, 0.2));
  await assert.rejects(service.transcribe(samples.buffer), /Install the selected speech model/);
  service.update({ enabled: false });
  installSparse(modelsDir, getSpeechModel(DEFAULT_SPEECH_MODEL_ID));
  await assert.rejects(service.transcribe(samples.buffer), /turned off/);
  service.update({ enabled: true });
  await assert.rejects(service.transcribe(new ArrayBuffer(0)), /empty/i);
  await assert.rejects(service.transcribe(new ArrayBuffer(3)), /audio/i);
  await assert.rejects(service.transcribe(new ArrayBuffer((MAX_DICTATION_SAMPLES + 1) * 2)), /too long/i);
  const result = await service.transcribe(samples.buffer.slice(0));
  assert.equal(result.text, 'text 3');
  assert.deepEqual(engine.calls.loads, [
    { modelPath: resolveSpeechModelPath(modelsDir, getSpeechModel(DEFAULT_SPEECH_MODEL_ID)) },
  ]);
  assert.deepEqual(engine.calls.transcripts, [3]);
  assert.ok(changes.some((status) => status.transcribing === true));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(engine.calls.disposed >= 1);
});

test('transcription error sets status.error and disposes the engine', async (t) => {
  const engine = fakeEngine();
  engine.transcribe = async () => {
    throw new Error('native failure');
  };
  const { modelsDir, service } = setup(t, { engine });
  installSparse(modelsDir, getSpeechModel(DEFAULT_SPEECH_MODEL_ID));
  await assert.rejects(service.transcribe(new ArrayBuffer(4)), /native failure/);
  assert.equal(service.status().transcribing, false);
  assert.equal(service.status().error, 'native failure');
  assert.ok(engine.calls.disposed >= 1);
});
