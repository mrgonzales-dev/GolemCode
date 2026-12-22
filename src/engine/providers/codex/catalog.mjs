import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { permissionLevel } from '../../chat/permissions.mjs';
import { providerCapabilities } from '../contracts.mjs';

const EXECUTABLE_NAME = process.platform === 'win32' ? 'codex.exe' : 'codex';

export function resolveCodexBinary({ binary, env = process.env, home = homedir() } = {}) {
  if (typeof binary === 'string' && binary.trim()) return binary.trim();
  if (typeof env?.GOLEMCODE_CODEX_BIN === 'string' && env.GOLEMCODE_CODEX_BIN.trim()) {
    return env.GOLEMCODE_CODEX_BIN.trim();
  }
  const candidates = [
    join(home, '.local', 'bin', EXECUTABLE_NAME),
    join(home, '.codex', 'bin', EXECUTABLE_NAME),
    '/opt/homebrew/bin/' + EXECUTABLE_NAME,
    '/usr/local/bin/' + EXECUTABLE_NAME,
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return EXECUTABLE_NAME;
}

export function codexCapabilities(overrides = {}) {
  return providerCapabilities({
    cancelSteer: false,
    backgroundCompaction: false,
    forkBeforeTurn: false,
    mcp: false,
    ...overrides,
  });
}

export function codexModelCatalog(models, { instanceId = 'codex', driver = 'codex' } = {}) {
  if (!Array.isArray(models)) return [];
  return models
    .filter((model) => model && typeof model === 'object' && model.hidden !== true)
    .map((model) => {
      const id = typeof model.model === 'string' ? model.model : typeof model.id === 'string' ? model.id : '';
      const efforts = Array.isArray(model.supportedReasoningEfforts) ? model.supportedReasoningEfforts : [];
      const variants = [
        ...new Set(
          efforts
            .map((effort) => (typeof effort === 'string' ? effort : effort?.reasoningEffort))
            .filter((effort) => typeof effort === 'string' && effort.trim().length > 0),
        ),
      ];
      const modalities = Array.isArray(model.inputModalities) ? model.inputModalities : [];
      return {
        id,
        instanceId,
        driver,
        providerID: 'codex',
        providerName: 'Codex',
        name: typeof model.displayName === 'string' && model.displayName ? model.displayName : id,
        variants,
        images: modalities.includes('image') === true,
        ...(model.isDefault === true ? { isDefault: true } : {}),
      };
    })
    .filter((model) => model.id)
    .sort((left, right) => (right.isDefault ? 1 : 0) - (left.isDefault ? 1 : 0) || left.name.localeCompare(right.name));
}

export function codexPermissionPolicy(permission = 'full-access') {
  const level = permissionLevel(permission);
  if (level === 'supervised') {
    return {
      approvalPolicy: 'untrusted',
      approvalsReviewer: 'user',
      sandbox: 'read-only',
      sandboxPolicy: { type: 'readOnly', networkAccess: false },
    };
  }
  if (level === 'auto-accept-edits') {
    return {
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      sandbox: 'workspace-write',
      sandboxPolicy: {
        type: 'workspaceWrite',
        writableRoots: [],
        networkAccess: false,
        excludeTmpdirEnvVar: false,
        excludeSlashTmp: false,
      },
    };
  }
  return {
    approvalPolicy: 'never',
    approvalsReviewer: 'user',
    sandbox: 'danger-full-access',
    sandboxPolicy: { type: 'dangerFullAccess' },
  };
}

export function codexTurnInput(text, files = []) {
  const input = [];
  if (typeof text === 'string' && text.length > 0) input.push({ type: 'text', text });
  for (const file of Array.isArray(files) ? files : []) {
    if (file && typeof file.uri === 'string' && file.uri.startsWith('data:')) {
      input.push({ type: 'image', url: file.uri });
    }
  }
  if (!input.length) input.push({ type: 'text', text: '' });
  return input;
}
