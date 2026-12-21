import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_SPEECH_MODEL_ID, getSpeechModel } from './catalog.mjs';

export function normalizeVoiceSettings(value) {
  return {
    enabled: typeof value?.enabled === 'boolean' ? value.enabled : true,
    modelId: getSpeechModel(value?.modelId)?.id ?? DEFAULT_SPEECH_MODEL_ID,
  };
}

export function readVoiceSettings(settingsPath) {
  try {
    return normalizeVoiceSettings(JSON.parse(readFileSync(settingsPath, 'utf8')));
  } catch (error) {
    if (error?.code === 'ENOENT' || error instanceof SyntaxError) {
      return normalizeVoiceSettings(null);
    }
    throw error;
  }
}

export function writeVoiceSettings(settingsPath, value) {
  const normalized = normalizeVoiceSettings(value);
  const temp = `${settingsPath}.tmp`;
  mkdirSync(dirname(settingsPath), { recursive: true });
  try {
    writeFileSync(temp, JSON.stringify(normalized, null, 2), { mode: 0o600 });
    renameSync(temp, settingsPath);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  return normalized;
}
