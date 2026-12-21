import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PcmResampler } from '../src/renderer/lib/pcmResampler.js';
import { microphoneErrorMessage, resampleAudioBuffer } from '../src/renderer/lib/voiceCapture.js';

const tone = (rate, i) => Math.sin((2 * Math.PI * 440 * i) / rate);

test('upsamples an 8 kHz headset to 16 kHz without a seam between blocks', () => {
  const input = Float32Array.from({ length: 800 }, (_, i) => tone(8000, i));
  const resampler = new PcmResampler(8000);
  const output = [...resampler.push(input.subarray(0, 333)), ...resampler.push(input.subarray(333))];
  assert.equal(output.length, 1599);
  // T3's original assertion uses toBeCloseTo(..., 1), i.e. within 0.05.
  output.forEach((sample, i) => assert.ok(Math.abs(sample - tone(16000, i)) < 0.05));
});

test('keeps resampled audio in range and cleans a 44.1 kHz tone', () => {
  const clamped = new PcmResampler(8000).push(Float32Array.of(0.9, 1.0004, -1.2, 0));
  assert.ok(clamped.every((sample) => sample >= -1 && sample <= 1));
  const input = Float32Array.from({ length: 44100 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 1000 * i) / 44100));
  const output = new PcmResampler(44100).push(input).slice(800, -800);
  const sin = (i) => Math.sin((2 * Math.PI * 1000 * i) / 16000);
  const cos = (i) => Math.cos((2 * Math.PI * 1000 * i) / 16000);
  let a = 0;
  let b = 0;
  output.forEach((sample, i) => {
    a += (sample * sin(i) * 2) / output.length;
    b += (sample * cos(i) * 2) / output.length;
  });
  let residual = 0;
  let total = 0;
  output.forEach((sample, i) => {
    residual += (sample - (a * sin(i) + b * cos(i))) ** 2;
    total += sample ** 2;
  });
  assert.ok(10 * Math.log10(residual / total) < -60);
});

test('resamples and downmixes a decoded audio buffer', () => {
  const frames = 16000;
  const left = Float32Array.from({ length: frames }, (_, i) => tone(16000, i));
  const right = Float32Array.from({ length: frames }, (_, i) => -tone(16000, i));
  const fake = {
    numberOfChannels: 2,
    length: frames,
    sampleRate: 16000,
    getChannelData: (channel) => (channel === 0 ? left : right),
  };
  const stereo = resampleAudioBuffer(fake);
  assert.equal(stereo.length, frames);
  assert.ok(stereo.every((sample) => Math.abs(sample) < 1e-5));
  const mono = { ...fake, numberOfChannels: 1, getChannelData: () => left };
  assert.equal(resampleAudioBuffer(mono).length, frames);
});

test('maps microphone errors to readable messages', () => {
  assert.match(microphoneErrorMessage({ name: 'NotAllowedError' }), /denied/i);
  assert.match(microphoneErrorMessage({ name: 'NotFoundError' }), /microphone/i);
  assert.match(microphoneErrorMessage(new Error('boom')), /boom/);
});
