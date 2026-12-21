import { createHash } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname } from 'node:path';
import { resolveSpeechModelPath, speechModelUrl } from './catalog.mjs';

export function isSpeechModelInstalled(modelsDir, model) {
  try {
    const stats = statSync(resolveSpeechModelPath(modelsDir, model));
    return stats.isFile() && stats.size === model.size;
  } catch {
    return false;
  }
}

export async function downloadSpeechModel({
  model,
  modelsDir,
  signal,
  onProgress,
  url = speechModelUrl(model),
  fetchImpl = fetch,
}) {
  signal?.throwIfAborted?.();
  const dest = resolveSpeechModelPath(modelsDir, model);
  if (isSpeechModelInstalled(modelsDir, model)) return dest;
  const part = `${dest}.part`;
  mkdirSync(dirname(dest), { recursive: true });
  let handle;
  let reader;
  let installed = false;
  try {
    const response = await fetchImpl(url, { signal, redirect: 'follow' });
    if (!response.ok) throw new Error(`Model download failed (${response.status}).`);
    if (!response.body?.getReader) throw new Error('Model download returned no response body.');
    reader = response.body.getReader();
    handle = await open(part, 'w', 0o600);
    const hash = createHash('sha256');
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      received += chunk.length;
      if (received > model.size) {
        throw new Error(`Downloaded file exceeds expected size (${model.size} bytes).`);
      }
      hash.update(chunk);
      await handle.write(chunk);
      onProgress?.({ received, total: model.size });
    }
    if (received !== model.size) {
      throw new Error(`Downloaded size ${received} does not match expected size ${model.size}.`);
    }
    if (hash.digest('hex') !== model.sha256) {
      throw new Error('Downloaded model checksum did not match SHA-256.');
    }
    await handle.close();
    handle = undefined;
    renameSync(part, dest);
    installed = true;
    return dest;
  } catch (error) {
    try {
      await reader?.cancel?.();
    } catch {
      // The stream may already be closed after abort or error.
    }
    throw error;
  } finally {
    await handle?.close().catch(() => {});
    if (!installed) rmSync(part, { force: true });
  }
}
