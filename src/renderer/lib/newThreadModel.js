import { modelKey } from '../../engine/providers/contracts.mjs';

export function resolveNewThreadModel(models, preference) {
  const preferred = preference && models.find((model) => modelKey(model) === modelKey(preference));
  return {
    model: preferred || models.find((model) => model.isDefault) || models[0],
    variant: preferred?.variants?.includes(preference?.variant) ? preference.variant : '',
  };
}
