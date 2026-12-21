import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  DEFAULT_SPEECH_MODEL_ID,
  SPEECH_MODELS,
  getSpeechModel,
  resolveSpeechModelPath,
  speechModelUrl,
} from '../src/main/speech/catalog.mjs';

test('catalog pins three curated models', () => {
  assert.deepEqual(
    SPEECH_MODELS.map((model) => model.id),
    [
      'handy-computer/parakeet-unified-en-0.6b-gguf',
      'handy-computer/canary-180m-flash-gguf',
      'handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf',
    ],
  );
  assert.equal(DEFAULT_SPEECH_MODEL_ID, 'handy-computer/parakeet-unified-en-0.6b-gguf');
  const parakeet = getSpeechModel(DEFAULT_SPEECH_MODEL_ID);
  assert.equal(parakeet.filename, 'parakeet-unified-en-0.6b-Q8_0.gguf');
  assert.equal(parakeet.size, 731357568);
  assert.equal(parakeet.sha256, '4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795');
  assert.equal(getSpeechModel('not/a-model'), null);
});

test('catalog builds pinned URLs and catalog-rooted paths', () => {
  const model = getSpeechModel('handy-computer/canary-180m-flash-gguf');
  assert.equal(
    speechModelUrl(model),
    'https://huggingface.co/handy-computer/canary-180m-flash-gguf/resolve/46b86384d1db59108d6e060a0fc00924cb58499f/canary-180m-flash-Q8_0.gguf',
  );
  assert.equal(
    resolveSpeechModelPath('/data', model),
    join('/data', 'handy-computer', 'canary-180m-flash-gguf', 'canary-180m-flash-Q8_0.gguf'),
  );
});
