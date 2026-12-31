export const SETTINGS_SECTIONS = Object.freeze([
  Object.freeze({ id: 'general', label: 'General' }),
  Object.freeze({ id: 'providers', label: 'Providers' }),
  Object.freeze({ id: 'voice', label: 'Voice' }),
  Object.freeze({ id: 'about', label: 'About' }),
]);

export function normalizeSettingsSection(id, sections = SETTINGS_SECTIONS) {
  if (sections.some((section) => section.id === id)) return id;
  return sections[0]?.id ?? 'general';
}
