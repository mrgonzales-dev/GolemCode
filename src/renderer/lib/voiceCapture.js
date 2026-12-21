import { MAX_DICTATION_MS } from '../../shared/speech.js';
import { PcmResampler } from './pcmResampler.js';

export function resampleAudioBuffer(audioBuffer) {
  if (!audioBuffer || audioBuffer.numberOfChannels < 1 || audioBuffer.length === 0) {
    throw new Error('No audio was recorded.');
  }
  const channels = audioBuffer.numberOfChannels;
  const mono = new Float32Array(audioBuffer.length);
  for (let channel = 0; channel < channels; channel++) {
    const data = audioBuffer.getChannelData(channel);
    for (let i = 0; i < mono.length; i++) mono[i] += data[i];
  }
  if (channels > 1) {
    for (let i = 0; i < mono.length; i++) mono[i] /= channels;
  }
  const resampler = new PcmResampler(audioBuffer.sampleRate);
  const outputs = [];
  let total = 0;
  for (let start = 0; start < mono.length; start += 4096) {
    const chunk = resampler.push(mono.subarray(start, Math.min(start + 4096, mono.length)));
    if (chunk.length) {
      outputs.push(chunk);
      total += chunk.length;
    }
  }
  const tail = resampler.flush();
  if (tail.length) {
    outputs.push(tail);
    total += tail.length;
  }
  const result = new Float32Array(total);
  let offset = 0;
  for (const output of outputs) {
    result.set(output, offset);
    offset += output.length;
  }
  return result;
}

export function microphoneErrorMessage(error) {
  const name = error?.name ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Microphone access was denied. Allow microphone access for GolemCode in system settings.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone was found. Connect one and try again.';
  }
  return error?.message || 'Could not start the microphone.';
}

export function createVoiceCapture({ onLevel, onMaxDuration, maxDurationMs = MAX_DICTATION_MS } = {}) {
  let stream = null;
  let context = null;
  let recorder = null;
  let chunks = [];
  let meterTimer = null;
  let maxTimer = null;
  let stopPromise = null;
  let state = 'idle';
  let cancelled = false;
  let lastLevel = 0;

  function clearTimers() {
    if (meterTimer) clearInterval(meterTimer);
    if (maxTimer) clearTimeout(maxTimer);
    meterTimer = null;
    maxTimer = null;
  }

  function cleanup() {
    clearTimers();
    for (const track of stream?.getTracks?.() ?? []) {
      try {
        track.stop();
      } catch {
        // Track may already be ended.
      }
    }
    stream = null;
    const closing = context;
    context = null;
    if (closing) {
      try {
        const result = closing.close();
        result?.catch?.(() => {});
      } catch {
        // Audio context may already be closed.
      }
    }
  }

  async function start() {
    if (state !== 'idle') throw new Error('Recording is already active.');
    state = 'starting';
    cancelled = false;
    try {
      const opened = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (cancelled || state !== 'starting') {
        for (const track of opened.getTracks()) track.stop();
        throw new Error('Recording cancelled.');
      }
      stream = opened;
      context = new window.AudioContext();
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      const sink = context.createGain();
      sink.gain.value = 0;
      source.connect(analyser);
      analyser.connect(sink);
      sink.connect(context.destination);
      await context.resume().catch(() => {});
      if (cancelled || state !== 'starting') throw new Error('Recording cancelled.');
      const candidates = ['audio/webm;codecs=opus', 'audio/webm'];
      const mimeType = candidates.find((type) => MediaRecorder.isTypeSupported(type));
      recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      chunks = [];
      recorder.ondataavailable = (event) => {
        if (event.data?.size > 0) chunks.push(event.data);
      };
      stopPromise = new Promise((resolve) => {
        recorder.onstop = resolve;
      });
      recorder.start();
      state = 'recording';
      const levelBuffer = new Float32Array(analyser.fftSize);
      meterTimer = setInterval(() => {
        if (state !== 'recording') return;
        analyser.getFloatTimeDomainData(levelBuffer);
        let sum = 0;
        for (let i = 0; i < levelBuffer.length; i++) sum += levelBuffer[i] * levelBuffer[i];
        const rms = Math.sqrt(sum / levelBuffer.length);
        const next = Math.min(1, rms * 4);
        lastLevel = lastLevel * 0.75 + next * 0.25;
        onLevel?.(lastLevel);
      }, 50);
      maxTimer = setTimeout(() => {
        if (state === 'recording') onMaxDuration?.();
      }, maxDurationMs);
    } catch (error) {
      cleanup();
      state = 'idle';
      if (error?.message === 'Recording cancelled.') throw error;
      throw new Error(microphoneErrorMessage(error));
    }
  }

  async function stop() {
    if (state !== 'recording') throw new Error('No recording is active.');
    state = 'stopping';
    clearTimers();
    try {
      const activeRecorder = recorder;
      const finished = stopPromise;
      if (activeRecorder.state !== 'inactive') activeRecorder.stop();
      await finished;
      if (cancelled) throw new Error('Recording cancelled.');
      if (chunks.length === 0) throw new Error('No audio was recorded.');
      const blob = new Blob(chunks, { type: activeRecorder.mimeType || 'audio/webm' });
      const bytes = await blob.arrayBuffer();
      let decoded;
      try {
        decoded = await context.decodeAudioData(bytes.slice(0));
      } catch {
        throw new Error('Could not decode the recording.');
      }
      const samples = resampleAudioBuffer(decoded);
      cleanup();
      state = 'idle';
      return samples;
    } catch (error) {
      cleanup();
      state = 'idle';
      throw error;
    }
  }

  function cancel() {
    if (state !== 'recording' && state !== 'stopping' && state !== 'starting') return;
    cancelled = true;
    if (recorder && state === 'recording') {
      try {
        recorder.stop();
      } catch {
        // Recorder may already be inactive.
      }
    }
    cleanup();
    state = 'idle';
  }

  return {
    start,
    stop,
    cancel,
    dispose() {
      cancelled = true;
      cancel();
    },
  };
}
