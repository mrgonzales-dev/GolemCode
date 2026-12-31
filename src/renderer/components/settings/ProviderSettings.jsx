import { useState } from 'react';
import { modelKey } from '../../../engine/providers/contracts.mjs';
import { SettingsGroup, SettingsPage, SettingsRow, SettingsSection } from './SettingsLayout.jsx';

const SETUP = {
  opencode: 'Run opencode, then use /connect to configure a provider.',
  codex: 'Run codex login to sign in.',
};

export function ProviderSettings({ snapshot, onRefresh, onSetDefault, onSetEnabled }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const { providers = [], models = [], connection, newThreadDefault } = snapshot;
  const savedKey = newThreadDefault ? modelKey(newThreadDefault) : '';
  const model = models.find((entry) => modelKey(entry) === savedKey);
  const refreshing = connection === 'connecting';

  async function run(action) {
    setError('');
    setPending(true);
    try {
      await action();
    } catch (failure) {
      setError(failure.message);
    } finally {
      setPending(false);
    }
  }

  function save(entry, variant = '') {
    if (!entry) return run(() => onSetDefault(null));
    const { id, providerID, instanceId } = entry;
    return run(() => onSetDefault({ id, providerID, instanceId, variant }));
  }

  return (
    <SettingsPage>
      <SettingsSection title="Connections">
        <SettingsGroup>
          {providers.map((provider) => (
            <SettingsRow
              key={provider.instanceId}
              label={provider.displayName}
              description={
                provider.enabled === false
                  ? ''
                  : [provider.error, provider.status === 'error' && SETUP[provider.driver]].filter(Boolean).join(' ')
              }
            >
              <div className="provider-settings-state">
                <span>
                  {provider.enabled === false
                    ? 'Disabled'
                    : provider.status === 'ready'
                      ? [provider.version, `${provider.models.length} models`].filter(Boolean).join(' · ')
                      : provider.status === 'error'
                        ? 'Unavailable'
                        : 'Checking…'}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-label={provider.displayName}
                  aria-checked={provider.enabled !== false}
                  className="provider-settings-switch"
                  disabled={pending}
                  onClick={() =>
                    void run(() =>
                      onSetEnabled({
                        instanceId: provider.instanceId,
                        enabled: provider.enabled === false,
                      }),
                    )
                  }
                />
              </div>
            </SettingsRow>
          ))}
          <SettingsRow label="Model catalog">
            <button
              type="button"
              className="provider-settings-control"
              disabled={refreshing || pending}
              onClick={() => void run(onRefresh)}
            >
              {refreshing ? 'Refreshing…' : 'Refresh models'}
            </button>
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>
      <SettingsSection title="New-thread defaults">
        <SettingsGroup>
          <SettingsRow label="Default model">
            <select
              aria-label="Default model"
              className="provider-settings-control"
              value={savedKey}
              disabled={pending || refreshing}
              onChange={(event) => void save(models.find((entry) => modelKey(entry) === event.target.value))}
            >
              <option value="">Automatic</option>
              {savedKey && !model && (
                <option value={savedKey} disabled>
                  {newThreadDefault.id} (unavailable)
                </option>
              )}
              {models.map((entry) => (
                <option key={modelKey(entry)} value={modelKey(entry)}>
                  {entry.name} · {entry.providerName ?? entry.providerID}
                </option>
              ))}
            </select>
          </SettingsRow>
          <SettingsRow label="Reasoning effort">
            <select
              aria-label="Reasoning effort"
              className="provider-settings-control"
              value={model?.variants?.includes(newThreadDefault?.variant) ? newThreadDefault.variant : ''}
              disabled={pending || refreshing || !model?.variants?.length}
              onChange={(event) => void save(model, event.target.value)}
            >
              <option value="">Model default</option>
              {model?.variants?.map((variant) => (
                <option key={variant} value={variant}>
                  {variant}
                </option>
              ))}
            </select>
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>
      {error && <p role="alert">{error}</p>}
    </SettingsPage>
  );
}
