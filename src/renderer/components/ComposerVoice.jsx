import { LoaderCircle, Mic, Square, X } from 'lucide-react';
import { voiceUiState } from '../lib/voiceUi.js';
import { IconButton } from './IconButton.jsx';
import { VoiceLevelLine } from './VoiceLevelLine.jsx';

export function ComposerVoice({ voice, shortcutLabel, onOpenSettings }) {
  const ui = voiceUiState({ phase: voice.phase, status: voice.status });
  const label =
    ui.mode === 'idle' ? `Start dictation (${shortcutLabel})` : ui.mode === 'recording' ? 'Stop dictation' : ui.label;
  const onClick = () => {
    if (ui.clickAction === 'open-settings') onOpenSettings('voice');
    else if (ui.clickAction === 'start') void voice.start();
    else if (ui.clickAction === 'stop') void voice.stop();
  };
  return (
    <IconButton
      label={label}
      className={'voice-button' + (ui.mode === 'recording' ? ' recording' : '')}
      disabled={ui.disabled}
      onPointerDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {ui.mode === 'recording' ? (
        <Square size={12} fill="currentColor" />
      ) : ui.mode === 'starting' || ui.mode === 'transcribing' ? (
        <LoaderCircle size={16} className="voice-spin" />
      ) : (
        <Mic size={16} />
      )}
    </IconButton>
  );
}

export function ComposerDictationPill({ voice }) {
  const recording = voice.phase === 'recording';
  const visible = recording || voice.phase === 'transcribing';
  if (!visible) return null;
  return (
    <div className="voice-pill-anchor" role="status" aria-label={recording ? 'Recording' : 'Transcribing…'}>
      <div className="voice-pill">
        <VoiceLevelLine levels={voice.levels} className={recording ? '' : 'dimmed'} />
      </div>
    </div>
  );
}

export function VoiceNotice({ voice, onOpenSettings }) {
  if (!voice.error) return null;
  return (
    <div className="voice-notice" role="alert">
      <span>{voice.error}</span>
      <button type="button" className="voice-notice-action" onClick={() => onOpenSettings('voice')}>
        Voice settings
      </button>
      <button
        type="button"
        className="voice-notice-close"
        aria-label="Dismiss dictation message"
        onClick={voice.dismissError}
      >
        <X size={13} />
      </button>
    </div>
  );
}
