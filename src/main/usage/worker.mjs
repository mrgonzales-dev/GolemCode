import { parentPort, workerData } from 'node:worker_threads';
import { readOpenCodeUsage } from '../../engine/providers/opencode/usage.mjs';

try {
  const { roots, sinceMs } = workerData ?? {};
  parentPort.postMessage({ ok: true, result: readOpenCodeUsage(roots, sinceMs) });
} catch (error) {
  parentPort.postMessage({ ok: false, message: error?.message || 'Could not scan OpenCode usage.' });
}
