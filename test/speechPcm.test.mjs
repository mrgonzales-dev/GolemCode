import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_DICTATION_SAMPLES, decodeSpeechPcm16, encodeSpeechPcm16, splitSpeechPcm } from '../src/shared/speech.js';

test('encodes clamped PCM16 and decodes back', () => {
  assert.equal(MAX_DICTATION_SAMPLES, 4800000);
  const encoded = encodeSpeechPcm16(Float32Array.of(-1, 0, 1, -1.2, 1.2, 0.5));
  assert.deepEqual(Array.from(encoded), [-32768, 0, 32767, -32768, 32767, 16384]);
  const decoded = decodeSpeechPcm16(encoded);
  assert.ok(Math.abs(decoded[0] + 1) < 1e-4);
  assert.ok(Math.abs(decoded[2] - 32767 / 32768) < 1e-5);
});

test('splits into fixed chunks without empty tails', () => {
  const lengths = (count) => splitSpeechPcm(new Float32Array(count)).map((chunk) => chunk.length);
  assert.deepEqual(lengths(1_000_000), [480000, 480000, 40000]);
  assert.deepEqual(lengths(960_000), [480000, 480000]);
  assert.deepEqual(lengths(0), []);
});
