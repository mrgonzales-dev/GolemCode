export const SPEECH_SAMPLE_RATE = 16000;
export const MAX_DICTATION_MS = 300000;
export const MAX_DICTATION_SAMPLES = SPEECH_SAMPLE_RATE * (MAX_DICTATION_MS / 1000);
export const SPEECH_CHUNK_SAMPLES = SPEECH_SAMPLE_RATE * 30;

export function encodeSpeechPcm16(samples) {
  const output = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    output[i] = Math.round(sample < 0 ? sample * 32768 : sample * 32767);
  }
  return output;
}

export function decodeSpeechPcm16(pcm16) {
  const output = new Float32Array(pcm16.length);
  for (let i = 0; i < pcm16.length; i++) output[i] = pcm16[i] / 32768;
  return output;
}

export function splitSpeechPcm(samples, maxSamples = SPEECH_CHUNK_SAMPLES) {
  if (!(maxSamples > 0)) throw new Error('Invalid speech chunk size.');
  const chunks = [];
  for (let start = 0; start < samples.length; start += maxSamples) {
    chunks.push(samples.subarray(start, Math.min(start + maxSamples, samples.length)));
  }
  return chunks;
}
