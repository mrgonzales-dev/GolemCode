export const DEFAULT_PROVIDER_INSTANCE = 'opencode';

export const PROVIDER_ERROR_CODES = {
  NOT_FOUND: 'provider.not_found',
  THREAD_BUSY: 'provider.thread_busy',
  AUTH_REQUIRED: 'provider.auth_required',
  UNSUPPORTED: 'provider.unsupported',
  REQUEST_GONE: 'provider.request_gone',
};

const DEFAULT_CAPABILITIES = {
  steering: true,
  cancelSteer: true,
  questions: true,
  permissions: ['supervised', 'auto-accept-edits', 'full-access'],
  manualCompaction: true,
  automaticCompaction: true,
  backgroundCompaction: false,
  fork: true,
  forkBeforeTurn: false,
  textGeneration: true,
  mcp: true,
};

export function providerError(code, message, extra = {}) {
  const error = new Error(message);
  Object.assign(error, extra);
  error.code = code;
  return error;
}

export function isProviderError(error, code) {
  return Boolean(error && error.code === code);
}

export function selectionInstanceId(selection, fallback = DEFAULT_PROVIDER_INSTANCE) {
  return selection?.instanceId || fallback;
}

export function selectionKey(selection) {
  return JSON.stringify([
    selectionInstanceId(selection),
    selection?.providerID ?? '',
    selection?.id ?? '',
    selection?.variant ?? '',
  ]);
}

export function sameSelection(a, b) {
  return selectionKey(a) === selectionKey(b);
}

export function modelKey(model) {
  return JSON.stringify([model?.instanceId ?? DEFAULT_PROVIDER_INSTANCE, model?.providerID ?? '', model?.id ?? '']);
}

export function providerCapabilities(overrides = {}) {
  const capabilities = { ...DEFAULT_CAPABILITIES, ...overrides };
  capabilities.permissions = [...(overrides.permissions ?? DEFAULT_CAPABILITIES.permissions)];
  return capabilities;
}
