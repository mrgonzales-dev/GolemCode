export const PROVIDER_ALIASES = { 'opencode-go': 'opencode' };
export const PROVIDER_LABELS = { opencode: 'OpenCode', 'opencode-go': 'OpenCode Go', codex: 'Codex' };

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

export function modelPickerGroup(model) {
  if (model.providerID === 'opencode-go') return 'opencode-go';
  return model.driver ?? model.instanceId ?? providerGroup(model.providerID);
}

export function groupModelPickerProviders(models) {
  const groups = new Map();
  for (const model of models) {
    const key = modelPickerGroup(model);
    let group = groups.get(key);
    if (!group) {
      group = { key, label: PROVIDER_LABELS[key] ?? model.providerName ?? key, models: [] };
      groups.set(key, group);
    }
    group.models.push(model);
  }
  return [...groups.values()];
}
