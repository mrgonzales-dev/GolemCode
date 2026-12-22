export const PROVIDER_ALIASES = { 'opencode-go': 'opencode' };
export const PROVIDER_LABELS = { opencode: 'OpenCode', codex: 'Codex' };

export const providerGroup = (providerID) => PROVIDER_ALIASES[providerID] ?? providerID;

export function providerInitials(label, fallback = 'AI') {
  const words = String(label ?? '')
    .split(/[\s\-_/]+/)
    .filter(Boolean);
  if (!words.length) return fallback;
  return (
    words.length > 1
      ? words
          .slice(0, 2)
          .map((word) => word[0])
          .join('')
      : words[0].slice(0, 2)
  ).toUpperCase();
}

export function providerView(providerID) {
  const id = typeof providerID === 'string' ? providerID : '';
  const group = providerGroup(id);
  return { group, label: PROVIDER_LABELS[group] ?? id };
}
