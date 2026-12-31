import { parentPort, workerData } from 'node:worker_threads';
import { readCodexUsage } from '../../engine/providers/codex/usage.mjs';
import { readOpenCodeUsage } from '../../engine/providers/opencode/usage.mjs';

try {
  const { roots, codexRoots, sinceMs } = workerData;
  const sources = [readOpenCodeUsage(roots, sinceMs), readCodexUsage(codexRoots, sinceMs)];
  parentPort.postMessage({
    ok: true,
    result: {
      files: sources.flatMap((source) => source.files),
      missing: sources.every((source) => source.missing),
      error: sources.some((source) => source.error),
    },
  });
} catch (error) {
  parentPort.postMessage({ ok: false, message: error?.message || 'Could not scan usage.' });
}
