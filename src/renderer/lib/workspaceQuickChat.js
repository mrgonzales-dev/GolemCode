const modelKey = (model) => JSON.stringify([model?.instanceId ?? 'opencode', model?.providerID, model?.id]);

export function resolveWorkspaceSendModel({
  selection = null,
  models = [],
  fallbackModel = null,
  fallbackVariant = '',
} = {}) {
  const selected =
    Array.isArray(models) && selection ? models.find((model) => modelKey(model) === modelKey(selection)) : null;
  const chosen = selected ?? fallbackModel ?? null;
  if (!chosen) return null;
  let variant = '';
  if (selected) {
    if (selection?.variant && chosen.variants?.includes(selection.variant)) variant = selection.variant;
  } else if (fallbackVariant && chosen.variants?.includes(fallbackVariant)) {
    variant = fallbackVariant;
  }
  return { model: chosen, variant };
}

export function workspaceQuickSendInput({ chatId, text, model, variant } = {}) {
  if (!chatId || typeof chatId !== 'string') return null;
  const clean = String(text ?? '').trim();
  if (!clean) return null;
  if (!model?.id || !model?.providerID) return null;
  return {
    chatId,
    text: clean,
    model: {
      id: model.id,
      providerID: model.providerID,
      instanceId: model.instanceId ?? 'opencode',
      ...(variant ? { variant } : {}),
    },
    mode: 'steer',
  };
}
