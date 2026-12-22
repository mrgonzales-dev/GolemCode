const text = (value) => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed || null;
};

export function aboutInfoLines(info) {
  return [
    { label: 'GolemCode', value: text(info?.appVersion) ?? 'Unknown' },
    { label: 'Electron', value: text(info?.electronVersion) ?? 'Unknown' },
    { label: 'OpenCode', value: text(info?.opencodeVersion) ?? 'Not connected' },
    { label: 'Codex', value: text(info?.codexVersion) ?? 'Not connected' },
  ];
}
