import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_SPEECH_MODEL_ID } from '../src/main/speech/catalog.mjs';
import { normalizeVoiceSettings, readVoiceSettings, writeVoiceSettings } from '../src/main/speech/settings.mjs';

test('voice settings default, validate, and fall back on bad files', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'golem-voice-settings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'nested', 'voice.json');
  assert.deepEqual(readVoiceSettings(file), { enabled: true, modelId: DEFAULT_SPEECH_MODEL_ID });
  assert.deepEqual(normalizeVoiceSettings({ enabled: false, modelId: 'unknown' }), {
    enabled: false,
    modelId: DEFAULT_SPEECH_MODEL_ID,
  });
  assert.deepEqual(normalizeVoiceSettings({ enabled: false, modelId: 'handy-computer/canary-180m-flash-gguf' }), {
    enabled: false,
    modelId: 'handy-computer/canary-180m-flash-gguf',
  });
  writeVoiceSettings(file, { enabled: false, modelId: 'handy-computer/canary-180m-flash-gguf' });
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {
    enabled: false,
    modelId: 'handy-computer/canary-180m-flash-gguf',
  });
  assert.deepEqual(readVoiceSettings(file), {
    enabled: false,
    modelId: 'handy-computer/canary-180m-flash-gguf',
  });
  writeFileSync(file, '{bad json');
  assert.deepEqual(readVoiceSettings(file), { enabled: true, modelId: DEFAULT_SPEECH_MODEL_ID });
});
