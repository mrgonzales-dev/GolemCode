import { CodexLogo } from './CodexLogo.jsx';
import { OpenCodeGoLogo } from './OpenCodeGoLogo.jsx';
import { OpenCodeLogo } from './OpenCodeLogo.jsx';
import { providerInitials } from '../../lib/providers.js';

export function ProviderIcon({ group, label, size = 20, plain = false }) {
  if (group === 'opencode') return <OpenCodeLogo size={size} />;
  if (group === 'opencode-go') return <OpenCodeGoLogo size={size} />;
  if (group === 'codex') return <CodexLogo size={size} />;
  return (
    <span
      className={'provider-badge' + (plain ? ' provider-badge-plain' : '')}
      style={{ width: size, height: size, fontSize: Math.max(8, size * 0.45) }}
      aria-hidden="true"
    >
      {providerInitials(label)}
    </span>
  );
}
