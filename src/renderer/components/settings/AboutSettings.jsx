import { useEffect, useState } from 'react';
import { aboutInfoLines } from '../../lib/aboutInfo.js';
import { GolemLogo } from '../icons/GolemLogo.jsx';
import { SettingsGroup, SettingsPage, SettingsRow, SettingsSection } from './SettingsLayout.jsx';

const defaultLoadInfo = () => window.golem.app.info();

export function AboutSettings({ loadInfo = defaultLoadInfo }) {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    loadInfo()
      .then((value) => {
        if (!cancelled) setInfo(value);
      })
      .catch((reason) => {
        if (!cancelled) setError(reason.message || 'Could not read app information.');
      });
    return () => {
      cancelled = true;
    };
  }, [loadInfo, attempt]);

  return (
    <SettingsPage>
      <SettingsSection title="About GolemCode" description="Desktop app and runtime versions for this installation.">
        <GolemLogo size={64} />
        {error ? (
          <div className="settings-error" role="alert">
            <span>{error}</span>
            <button
              type="button"
              className="settings-link-button"
              onClick={() => {
                setError('');
                setAttempt((n) => n + 1);
              }}
            >
              Retry
            </button>
          </div>
        ) : (
          <SettingsGroup>
            {aboutInfoLines(info).map((line) => (
              <SettingsRow key={line.label} label={line.label}>
                <span className="settings-value">{info ? line.value : 'Loading…'}</span>
              </SettingsRow>
            ))}
          </SettingsGroup>
        )}
      </SettingsSection>
    </SettingsPage>
  );
}
