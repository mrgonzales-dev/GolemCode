import { useEffect, useState } from 'react';
import { formatModelSize } from '../../lib/voiceUi.js';
import { SettingsGroup, SettingsPage, SettingsRow, SettingsSection, SettingsToggle } from './SettingsLayout.jsx';

const api = window.golem;

export function VoiceSettings() {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    const unsubscribe = api.voice.subscribe((next) => {
      if (!cancelled) setStatus(next);
    });
    api.voice
      .status()
      .then((next) => {
        if (!cancelled) setStatus(next);
      })
      .catch((reason) => {
        if (!cancelled) setError(reason?.message || 'Could not read voice settings.');
      });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);

  async function act(action) {
    setError('');
    try {
      const next = await action();
      if (next && typeof next === 'object' && 'models' in next) setStatus(next);
    } catch (reason) {
      setError(reason?.message || 'Voice settings could not be updated.');
    }
  }

  if (!status) {
    return (
      <SettingsPage>
        <SettingsSection title="Voice">
          <p className="settings-section-description">Loading voice settings…</p>
          {error && (
            <div className="settings-error" role="alert">
              <span>{error}</span>
            </div>
          )}
        </SettingsSection>
      </SettingsPage>
    );
  }

  const selected = status.models?.find((model) => model.id === status.modelId);
  const activeDownload = status.download;
  const percent = activeDownload
    ? Math.max(0, Math.min(100, Math.floor((activeDownload.received / Math.max(1, activeDownload.total)) * 100)))
    : 0;
  const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘⇧D' : 'Ctrl+Shift+D';
  const message = error || status.error;

  return (
    <SettingsPage>
      {message && (
        <div className="settings-error" role="alert">
          <span>{message}</span>
          {selected && !selected.installed && !activeDownload && (
            <button
              type="button"
              className="settings-link-button"
              onClick={() => void act(() => api.voice.download(status.modelId))}
            >
              Retry
            </button>
          )}
        </div>
      )}
      <SettingsSection
        title="Dictation"
        description="Speak into the composer and review the transcript before sending. Audio and transcripts stay on this computer."
      >
        <SettingsGroup>
          <SettingsRow label="Enable dictation" description="Turn local dictation on or off.">
            <SettingsToggle
              label="Enable dictation"
              checked={status.enabled}
              disabled={status.transcribing}
              onChange={(enabled) => void act(() => api.voice.update({ enabled }))}
            />
          </SettingsRow>
          <SettingsRow label="Transcribe with" description="Local speech recognition runs on this computer.">
            <span className="settings-value">This computer</span>
          </SettingsRow>
          <SettingsRow label="Start dictation" description="Toggles dictation in the composer.">
            <kbd className="settings-kbd">{shortcut}</kbd>
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>
      <SettingsSection
        title="Speech model"
        description="Models are downloaded once from Hugging Face and verified before use."
      >
        <SettingsGroup>
          <SettingsRow
            label="Model"
            description={selected ? `${selected.description} Languages: ${selected.languages.join(', ')}.` : undefined}
          >
            <div className="settings-model-control">
              <select
                className="settings-select"
                aria-label="Speech model"
                value={status.modelId}
                disabled={status.transcribing || Boolean(activeDownload)}
                onChange={(event) => void act(() => api.voice.update({ modelId: event.target.value }))}
              >
                {status.models.map((model) => (
                  <option key={model.id} value={model.id}>
                    {`${model.name} (${formatModelSize(model.size)})${model.installed ? ' — Installed' : ''}`}
                  </option>
                ))}
              </select>
              {selected?.installed ? <span className="settings-badge">Installed</span> : null}
            </div>
          </SettingsRow>
          {!selected?.installed && (
            <SettingsRow
              label={activeDownload?.modelId === status.modelId ? 'Downloading model' : 'Install model'}
              description={
                activeDownload?.modelId === status.modelId
                  ? `${percent}% · ${formatModelSize(activeDownload.received)} of ${formatModelSize(activeDownload.total)}`
                  : selected
                    ? `Download ${formatModelSize(selected.size)} to transcribe on this computer.`
                    : 'Choose a speech model to download.'
              }
            >
              {activeDownload?.modelId === status.modelId ? (
                <div className="settings-download">
                  <div
                    className="settings-progress"
                    role="progressbar"
                    aria-label="Model download"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={percent}
                  >
                    <span style={{ width: `${percent}%` }} />
                  </div>
                  <button
                    type="button"
                    className="settings-button"
                    onClick={() => void act(() => api.voice.cancelDownload())}
                  >
                    Cancel
                  </button>
                </div>
              ) : activeDownload ? (
                <div className="settings-download">
                  <span className="settings-value">Another download is in progress</span>
                  <button type="button" className="settings-button" disabled>
                    Download
                  </button>
                </div>
              ) : selected ? (
                <button
                  type="button"
                  className="settings-button primary"
                  onClick={() => void act(() => api.voice.download(status.modelId))}
                >
                  Download ({formatModelSize(selected.size)})
                </button>
              ) : null}
            </SettingsRow>
          )}
        </SettingsGroup>
      </SettingsSection>
    </SettingsPage>
  );
}
