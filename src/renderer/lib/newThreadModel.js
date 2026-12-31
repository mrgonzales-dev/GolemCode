import { modelKey } from '../../engine/providers/contracts.mjs';

export function resolveNewThreadModel(models, preference) {
  const preferred = preference && models.find((model) => modelKey(model) === modelKey(preference));
  return {
    model: preferred || models.find((model) => model.isDefault) || models[0],
    variant: preferred?.variants?.includes(preference?.variant) ? preference.variant : '',
  };
}

export function resolveComposerModel({
  models,
  selection,
  selectionDisabled = false,
  placeholder = false,
  isNewThread = false,
  newThreadDefault = null,
}) {
  // A disabled provider on a real thread keeps the empty-catalog guard so the
  // user explicitly re-picks instead of silently switching that thread's model.
  // A placeholder pin is only a convenience default: when its provider is
  // disabled, resolve against the enabled catalog and the configured new-thread
  // default while the stale pin stays persisted for when the provider returns.
  const preference =
    selectionDisabled && placeholder
      ? (newThreadDefault ?? null)
      : (selection ?? (isNewThread ? newThreadDefault : null));
  const resolverModels = selectionDisabled && !placeholder ? [] : models;
  return resolveNewThreadModel(resolverModels, preference);
}

export function selectionInput(model, variant = '') {
  if (!model || typeof model.id !== 'string' || model.id.length === 0) return null;
  return {
    id: model.id,
    providerID: model.providerID,
    instanceId: model.instanceId,
    variant: variant ?? '',
  };
}
