import { Worker } from 'node:worker_threads';

export function scanOpenCodeUsageInWorker({ roots, sinceMs }) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.mjs', import.meta.url), {
      workerData: { roots, sinceMs },
    });
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      callback(value);
      void worker.terminate().catch(() => {});
    };
    worker.once('message', (message) => {
      if (message?.ok) finish(resolve, message.result);
      else finish(reject, new Error(message?.message || 'Could not scan OpenCode usage.'));
    });
    worker.once('error', (error) => finish(reject, error));
    worker.once('exit', (code) => {
      if (code !== 0) finish(reject, new Error('OpenCode usage scan stopped unexpectedly.'));
      else finish(reject, new Error('OpenCode usage scan ended without a result.'));
    });
  });
}
