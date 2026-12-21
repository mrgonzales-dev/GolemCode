import {
  SettingsGroup,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  SettingsSegmented,
  SettingsToggle,
} from './SettingsLayout.jsx';

const FOLLOW_UP_OPTIONS = [
  { value: 'steer', label: 'Steer' },
  { value: 'queue', label: 'Queue' },
];

export function GeneralSettings({
  backgroundCompaction,
  followUpBehavior,
  onToggleBackgroundCompaction,
  onChangeFollowUpBehavior,
}) {
  return (
    <SettingsPage>
      <SettingsSection title="Chat behavior">
        <SettingsGroup>
          {backgroundCompaction?.supported && (
            <SettingsRow
              label="Background compaction"
              description="Compact long contexts in the background. Applies the next time GolemCode starts OpenCode."
            >
              <SettingsToggle
                label="Background compaction"
                checked={Boolean(backgroundCompaction.enabled)}
                onChange={onToggleBackgroundCompaction}
              />
            </SettingsRow>
          )}
          <SettingsRow
            label="Follow-ups"
            description="Messages sent while a turn is running: steer the current turn or queue behind it."
          >
            <SettingsSegmented
              label="Follow-up behavior"
              value={followUpBehavior}
              options={FOLLOW_UP_OPTIONS}
              onChange={onChangeFollowUpBehavior}
            />
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>
    </SettingsPage>
  );
}
