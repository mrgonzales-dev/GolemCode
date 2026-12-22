const LANGUAGE_BY_EXTENSION = {
  js: 'JavaScript',
  jsx: 'JavaScript',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  ts: 'TypeScript',
  tsx: 'TypeScript',
  json: 'JSON',
  md: 'Markdown',
  css: 'CSS',
  html: 'HTML',
  py: 'Python',
  rs: 'Rust',
};

export function fileName(path) {
  if (typeof path !== 'string' || !path) return '';
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? '';
}

export function languageLabel(path) {
  const name = fileName(path);
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return 'Plain Text';
  const extension = name.slice(dot + 1).toLowerCase();
  return LANGUAGE_BY_EXTENSION[extension] ?? extension.toUpperCase();
}

export function splitEditorText(text) {
  const value = typeof text === 'string' ? text : '';
  const eol = value.includes('\r\n') ? '\r\n' : '\n';
  const normalized = value.replace(/\r\n?/g, '\n');
  return { text: normalized, eol };
}

export function createEditorSession() {
  return { tabs: [], activePath: null };
}

export function openEditorTab(session, { path, kind }) {
  const exists = session.tabs.some((tab) => tab.path === path);
  if (exists) return { ...session, activePath: path };
  const tab = { path, name: fileName(path), kind };
  return { ...session, tabs: [...session.tabs, tab], activePath: path };
}

export function activateEditorTab(session, path) {
  const exists = session.tabs.some((tab) => tab.path === path);
  if (!exists) return session;
  return { ...session, activePath: path };
}

export function closeEditorTab(session, path) {
  const index = session.tabs.findIndex((tab) => tab.path === path);
  if (index === -1) return session;
  const tabs = session.tabs.filter((tab) => tab.path !== path);
  if (session.activePath !== path) return { ...session, tabs };
  const next = tabs[Math.min(index, tabs.length - 1)]?.path ?? null;
  return { tabs, activePath: next };
}

export function activeEditorTab(session) {
  if (!session?.activePath) return null;
  return session.tabs.find((tab) => tab.path === session.activePath) ?? null;
}
