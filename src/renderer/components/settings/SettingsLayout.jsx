export function SettingsPage({ children }) {
  return <div className="settings-page">{children}</div>;
}

export function SettingsSection({ title, description, children }) {
  return (
    <section className="settings-section">
      <h3 className="settings-section-title">{title}</h3>
      {description && <p className="settings-section-description">{description}</p>}
      {children}
    </section>
  );
}

export function SettingsGroup({ children }) {
  return <div className="settings-group">{children}</div>;
}

export function SettingsRow({ label, description, children, nested = false }) {
  return (
    <div className={'settings-row' + (nested ? ' nested' : '')}>
      <div className="settings-row-text">
        <span className="settings-row-label">{label}</span>
        {description && <span className="settings-row-description">{description}</span>}
      </div>
      <div className="settings-row-control">{children}</div>
    </div>
  );
}

export function SettingsToggle({ label, checked, onChange, disabled = false }) {
  return (
    <button
      type="button"
      role="switch"
      className="settings-toggle"
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="settings-toggle-knob" />
    </button>
  );
}

export function SettingsSegmented({ label, value, options, onChange, disabled = false }) {
  return (
    <div className="settings-segmented" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className="settings-segment"
          aria-pressed={option.value === value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
