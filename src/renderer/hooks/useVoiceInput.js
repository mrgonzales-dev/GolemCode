import { useCallback, useEffect, useRef, useState } from 'react';
import { encodeSpeechPcm16 } from '../../shared/speech.js';
import { createLevelHistory } from '../lib/voiceUi.js';
import { createVoiceCapture } from '../lib/voiceCapture.js';

const api = window.golem;

export function useVoiceInput({ onTranscript }) {
  const [status, setStatus] = useState(null);
  const [phase, setPhaseState] = useState('idle');
  const [error, setError] = useState('');
  const [levels] = useState(() => createLevelHistory());
  const phaseRef = useRef('idle');
  const statusRef = useRef(null);
  const onTranscriptRef = useRef(onTranscript);
  const stopRef = useRef(() => {});
  const captureRef = useRef(null);
  const tokenRef = useRef(0);

  const setPhase = useCallback((next) => {
    phaseRef.current = next;
    setPhaseState(next);
  }, []);

  const applyStatus = useCallback((next) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const disposeCapture = useCallback(() => {
    const capture = captureRef.current;
    captureRef.current = null;
    capture?.dispose();
  }, []);

  useEffect(() => {
    onTranscriptRef.current = onTranscript;
  }, [onTranscript]);

  useEffect(() => {
    let active = true;
    const unsubscribe = api.voice.subscribe((next) => {
      if (!active) return;
      applyStatus(next);
    });
    api.voice
      .status()
      .then((next) => {
        if (active) applyStatus(next);
      })
      .catch((reason) => {
        if (active) setError(reason?.message || 'Could not read voice settings.');
      });
    return () => {
      active = false;
      unsubscribe?.();
      tokenRef.current += 1;
      disposeCapture();
      phaseRef.current = 'idle';
    };
  }, [applyStatus, disposeCapture]);

  const start = useCallback(async () => {
    const currentPhase = phaseRef.current;
    if (currentPhase === 'starting' || currentPhase === 'recording' || currentPhase === 'transcribing') {
      return;
    }
    const currentStatus = statusRef.current;
    const selected = currentStatus?.models?.find((model) => model.id === currentStatus.modelId);
    if (!currentStatus?.enabled) {
      setError('Turn on dictation in Settings → Voice.');
      setPhase('error');
      return;
    }
    if (!selected?.installed) {
      setError('Download the selected speech model in Settings → Voice.');
      setPhase('error');
      return;
    }
    const token = ++tokenRef.current;
    setError('');
    setPhase('starting');
    const capture = createVoiceCapture({
      onLevel: (level) => levels.push(level),
      onMaxDuration: () => {
        if (tokenRef.current === token) void stopRef.current?.();
      },
    });
    captureRef.current = capture;
    try {
      await capture.start();
      if (token !== tokenRef.current) {
        capture.dispose();
        return;
      }
      setPhase('recording');
    } catch (reason) {
      if (token !== tokenRef.current) {
        capture.dispose();
        return;
      }
      if (captureRef.current === capture) captureRef.current = null;
      capture.dispose();
      setError(reason?.message || 'Could not start the microphone.');
      setPhase('error');
    }
  }, [levels, setPhase]);

  const stop = useCallback(async () => {
    if (phaseRef.current !== 'recording' || !captureRef.current) return;
    const capture = captureRef.current;
    const token = tokenRef.current;
    setPhase('transcribing');
    try {
      const samples = await capture.stop();
      if (token !== tokenRef.current) return;
      const pcm = encodeSpeechPcm16(samples);
      const result = await api.voice.transcribe(pcm.buffer);
      if (token !== tokenRef.current) return;
      const transcript = typeof result?.text === 'string' ? result.text : '';
      if (!transcript.trim()) {
        setError('No speech recognized.');
        setPhase('error');
        return;
      }
      onTranscriptRef.current(transcript);
      setPhase('idle');
    } catch (reason) {
      if (token !== tokenRef.current) return;
      setError(reason?.message || 'Could not transcribe the recording.');
      setPhase('error');
    } finally {
      if (captureRef.current === capture) {
        captureRef.current = null;
        capture.dispose();
      }
    }
  }, [setPhase]);

  useEffect(() => {
    stopRef.current = stop;
  }, [stop]);

  const cancel = useCallback(() => {
    if (phaseRef.current === 'transcribing') return;
    if (phaseRef.current === 'starting' || phaseRef.current === 'recording') {
      tokenRef.current += 1;
      const capture = captureRef.current;
      captureRef.current = null;
      capture?.cancel();
      capture?.dispose();
    }
    setPhase('idle');
    setError('');
  }, [setPhase]);

  const dismissError = useCallback(() => {
    setError('');
    if (phaseRef.current === 'error') setPhase('idle');
  }, [setPhase]);

  const toggle = useCallback(() => {
    const currentPhase = phaseRef.current;
    if (currentPhase === 'starting' || currentPhase === 'transcribing') return;
    if (currentPhase === 'recording') void stop();
    else void start();
  }, [start, stop]);

  return { status, phase, error, levels, start, stop, cancel, toggle, dismissError };
}
