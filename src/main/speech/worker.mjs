import { availableParallelism, cpus } from 'node:os';
import { splitSpeechPcm } from '../../shared/speech.js';

let model = null;
let session = null;

function dispose() {
  session?.dispose?.();
  model?.dispose?.();
  session = null;
  model = null;
}

async function handle(message) {
  if (message.type === 'load') {
    dispose();
    try {
      const speech = await import('transcribe-cpp');
      const threads = availableParallelism?.() ?? cpus().length ?? 1;
      const loaded = await speech.TranscribeModel.load(message.modelPath, { backend: 'auto' });
      model = loaded;
      session = model.createSession({ nThreads: Math.min(4, Math.max(1, threads)) });
      return undefined;
    } catch (error) {
      dispose();
      throw error;
    }
  }
  if (message.type === 'transcribe') {
    if (!session) throw new Error('Speech worker is not loaded.');
    const texts = [];
    for (const chunk of splitSpeechPcm(message.pcm)) {
      const result = await session.run(chunk, { timestamps: 'none' });
      const text = (result?.text ?? '').trim();
      if (text) texts.push(text);
    }
    return texts.join(' ');
  }
  if (message.type === 'unload') {
    dispose();
    return undefined;
  }
  throw new Error(`Unknown speech worker request: ${message.type}`);
}

process.on('message', async (message) => {
  try {
    const result = await handle(message);
    process.send({ type: 'reply', id: message.id, ok: true, result });
  } catch (error) {
    process.send({
      type: 'reply',
      id: message.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
process.on('disconnect', () => process.kill(process.pid, 'SIGKILL'));
