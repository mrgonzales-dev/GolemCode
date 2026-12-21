export function supportsBackgroundCompaction(version) {
  const parts = /^(?:opencode\s+)?v?2\.(\d+)\.(\d+)/i.exec(version);
  return Boolean(parts && (Number(parts[1]) > 3 || (Number(parts[1]) === 3 && Number(parts[2]) >= 1)));
}

export function withoutBackgroundCompaction(inlineConfig) {
  const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  try {
    const config = JSON.parse(inlineConfig || '{}');
    if (!object(config) || (config.compaction !== undefined && !object(config.compaction))) return undefined;
    return JSON.stringify({ ...config, compaction: { ...config.compaction, background: false } });
  } catch {
    return undefined;
  }
}

// Providers GolemCode does not offer in the picker.
const HIDDEN_PROVIDERS = new Set(['ollama']);

export function modelCatalog(models, providers, defaultModel) {
  const names = new Map(providers.map((provider) => [provider.id, provider.name]));
  return models
    .filter(
      (model) => model.enabled !== false && model.status !== 'deprecated' && !HIDDEN_PROVIDERS.has(model.providerID),
    )
    .map((model) => ({
      id: model.id,
      providerID: model.providerID,
      name: model.name || model.id,
      providerName: names.get(model.providerID) || model.providerID,
      variants: (model.variants ?? []).map((variant) => variant.id),
      images: Boolean(model.capabilities?.input?.includes('image')),
      isDefault: model.id === defaultModel?.id && model.providerID === defaultModel?.providerID,
    }))
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));
}
