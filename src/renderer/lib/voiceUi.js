export function voiceUiState({ phase, status }) {
  if (phase === 'recording') {
    return { mode: 'recording', label: 'Stop dictation', clickAction: 'stop', disabled: false };
  }
  if (phase === 'starting') {
    return {
      mode: 'starting',
      label: 'Starting microphone…',
      clickAction: 'none',
      disabled: true,
    };
  }
  if (phase === 'transcribing' || status?.transcribing) {
    return {
      mode: 'transcribing',
      label: 'Transcribing…',
      clickAction: 'none',
      disabled: true,
    };
  }
  if (!status) {
    return {
      mode: 'settings',
      label: 'Set up dictation in Settings → Voice',
      clickAction: 'open-settings',
      disabled: false,
    };
  }
  if (!status.enabled) {
    return {
      mode: 'settings',
      label: 'Turn on dictation in Settings → Voice',
      clickAction: 'open-settings',
      disabled: false,
    };
  }
  const selected = status.models?.find((model) => model.id === status.modelId);
  if (!selected?.installed) {
    return {
      mode: 'settings',
      label: 'Download a speech model in Settings → Voice',
      clickAction: 'open-settings',
      disabled: false,
    };
  }
  return { mode: 'idle', label: 'Start dictation', clickAction: 'start', disabled: false };
}

export function createLevelHistory(length = 64) {
  const size = Math.max(1, Math.trunc(length) || 1);
  const history = new Float32Array(size);
  const listeners = new Set();
  return {
    history,
    push(level) {
      const clamped = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
      history.copyWithin(0, 1);
      history[size - 1] = clamped;
      for (const listener of listeners) {
        try {
          listener();
        } catch {
          // A meter subscriber should not break recording.
        }
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function formatModelSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 MB';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}
