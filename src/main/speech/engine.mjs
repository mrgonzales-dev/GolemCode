import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function createSpeechEngine({
  workerPath = fileURLToPath(new URL('./worker.mjs', import.meta.url)),
  forkImpl = fork,
} = {}) {
  let child = null;
  let loaded = false;
  let nextId = 1;
  const pending = new Map();
  let stderrTail = '';

  function failAll(error) {
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  }

  function exitError() {
    const tail = stderrTail.trim();
    return new Error(`Speech worker exited.${tail ? ` ${tail}` : ''}`);
  }

  function start() {
    if (child) return child;
    stderrTail = '';
    const proc = forkImpl(workerPath, [], {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      serialization: 'advanced',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    child = proc;
    proc.stderr?.setEncoding?.('utf8');
    proc.stderr?.on?.('data', (chunk) => {
      stderrTail = (stderrTail + chunk).slice(-4000);
    });
    const fail = (error) => {
      if (child !== proc) return;
      child = null;
      loaded = false;
      failAll(error);
    };
    proc.on?.('message', (message) => {
      if (message?.type !== 'reply') return;
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      if (message.ok) entry.resolve(message.result);
      else entry.reject(new Error(message.error || 'Speech worker failed.'));
    });
    proc.on?.('error', (error) => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // The worker may already have exited.
      }
      fail(new Error(`Speech worker failed: ${error.message}`));
    });
    proc.on?.('exit', () => fail(exitError()));
    proc.on?.('close', () => fail(exitError()));
    return proc;
  }

  function request(message) {
    return new Promise((resolve, reject) => {
      if (!child) {
        reject(new Error('Speech worker is not running.'));
        return;
      }
      const id = nextId++;
      pending.set(id, { resolve, reject });
      child.send({ ...message, id }, (error) => {
        if (error && pending.delete(id)) {
          reject(new Error(error.message || 'Could not send to the speech worker.'));
        }
      });
    });
  }

  return {
    async load({ modelPath }) {
      if (loaded) return;
      const proc = start();
      try {
        await request({ type: 'load', modelPath });
      } catch (error) {
        if (child === proc) {
          child = null;
          loaded = false;
          failAll(new Error('Speech worker stopped.'));
          try {
            proc.kill('SIGKILL');
          } catch {
            // The worker may already have exited.
          }
        }
        throw error;
      }
      loaded = true;
    },
    async transcribe(samples) {
      if (!loaded || !child) throw new Error('Speech worker is not loaded.');
      return request({ type: 'transcribe', pcm: samples });
    },
    dispose() {
      const proc = child;
      child = null;
      loaded = false;
      failAll(new Error('Speech worker stopped.'));
      try {
        proc?.kill('SIGKILL');
      } catch {
        // The worker may already have exited.
      }
    },
  };
}
