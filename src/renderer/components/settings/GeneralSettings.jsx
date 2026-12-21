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
  agentPoke,
  onToggleBackgroundCompaction,
  onChangeFollowUpBehavior,
  onToggleAgentPoke,
  onToggleAgentPokeAutoStart,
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
          <SettingsRow
            label="Agent Poke"
            description="Automatically inject a short update from a finished background agent into the main thread."
          >
            <SettingsToggle label="Agent Poke" checked={Boolean(agentPoke?.enabled)} onChange={onToggleAgentPoke} />
          </SettingsRow>
          {agentPoke?.enabled && (
            <SettingsRow
              nested
              label="Auto-start"
              description="Start a main-thread turn automatically when an agent finishes. When off, the finished agent shimmers in the Agents card until you open or hand it off."
            >
              <SettingsToggle
                label="Agent Poke auto-start"
                checked={Boolean(agentPoke?.autoStart)}
                onChange={onToggleAgentPokeAutoStart}
              />
            </SettingsRow>
          )}
        </SettingsGroup>
      </SettingsSection>
    </SettingsPage>
  );
}
