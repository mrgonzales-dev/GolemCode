export const PERMISSION_LEVELS = [
  { id: 'supervised', label: 'Supervised', hint: 'Ask before commands, edits, and outside files' },
  { id: 'auto-accept-edits', label: 'Auto-accept edits', hint: 'Apply edits freely, ask before shell commands' },
  { id: 'full-access', label: 'Full access', hint: 'Approve everything, never ask questions', isDefault: true },
];

const PERMISSION_RULES = {
  supervised: [
    { action: 'shell', resource: '*', effect: 'ask' },
    { action: 'edit', resource: '*', effect: 'ask' },
    { action: 'external_directory', resource: '*', effect: 'ask' },
  ],
  'auto-accept-edits': [
    { action: 'shell', resource: '*', effect: 'ask' },
    { action: 'edit', resource: '*', effect: 'allow' },
    { action: 'external_directory', resource: '*', effect: 'ask' },
  ],
  'full-access': [
    { action: '*', resource: '*', effect: 'allow' },
    { action: 'question', resource: '*', effect: 'deny' },
  ],
};

const LEGACY_PERMISSIONS = { ask: 'supervised', auto: 'full-access', autonomous: 'full-access' };

export function permissionLevel(level) {
  return LEGACY_PERMISSIONS[level] ?? (PERMISSION_RULES[level] ? level : 'full-access');
}

export function normalizePermissionLevel(level) {
  const normalized = LEGACY_PERMISSIONS[level] ?? level;
  if (!PERMISSION_RULES[normalized]) throw new Error('Unknown permission level.');
  return normalized;
}

export function permissionRules(level) {
  return PERMISSION_RULES[permissionLevel(level)];
}
