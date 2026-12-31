import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SETTINGS_SECTIONS, normalizeSettingsSection } from '../src/renderer/lib/settingsSections.js';

test('settings sections list General, Providers, Voice, then About', () => {
  assert.deepEqual(
    SETTINGS_SECTIONS.map((section) => [section.id, section.label]),
    [
      ['general', 'General'],
      ['providers', 'Providers'],
      ['voice', 'Voice'],
      ['about', 'About'],
    ],
  );
});

test('normalizeSettingsSection accepts known ids and falls back to the first section', () => {
  assert.equal(normalizeSettingsSection('voice'), 'voice');
  assert.equal(normalizeSettingsSection('about'), 'about');
  assert.equal(normalizeSettingsSection('missing'), 'general');
  assert.equal(normalizeSettingsSection(null), 'general');
  assert.equal(normalizeSettingsSection('about', [{ id: 'only', label: 'Only' }]), 'only');
});
