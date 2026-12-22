export const PERMISSION_LEVELS = [
  { id: 'supervised', label: 'Supervised', hint: 'Ask before commands, edits, and outside files' },
  { id: 'auto-accept-edits', label: 'Auto-accept edits', hint: 'Apply edits freely, ask before shell commands' },
  { id: 'full-access', label: 'Full access', hint: 'Approve everything, never ask questions', isDefault: true },
];

const VALID_PERMISSIONS = new Set(PERMISSION_LEVELS.map((level) => level.id));
const LEGACY_PERMISSIONS = { ask: 'supervised', auto: 'full-access', autonomous: 'full-access' };

export function permissionLevel(level) {
  return LEGACY_PERMISSIONS[level] ?? (VALID_PERMISSIONS.has(level) ? level : 'full-access');
}

export function normalizePermissionLevel(level) {
  const normalized = LEGACY_PERMISSIONS[level] ?? level;
  if (!VALID_PERMISSIONS.has(normalized)) throw new Error('Unknown permission level.');
  return normalized;
}
