import { OpenCodeLogo } from './OpenCodeLogo.jsx';
import { providerInitials } from '../lib/providers.js';

export function ProviderIcon({ group, label, size = 20, plain = false }) {
  if (group === 'opencode') return <OpenCodeLogo size={size} />;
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
