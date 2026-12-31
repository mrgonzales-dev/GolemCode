import { modelKey } from '../../engine/providers/contracts.mjs';

export function resolveNewThreadModel(models, preference) {
  const preferred = preference && models.find((model) => modelKey(model) === modelKey(preference));
  return {
    model: preferred || models.find((model) => model.isDefault) || models[0],
    variant: preferred?.variants?.includes(preference?.variant) ? preference.variant : '',
  };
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
