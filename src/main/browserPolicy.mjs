import { allowedGuestUrl, isBrowserPartition } from '../shared/browser.js';

export const BROWSER_ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write']);

export function browserPermissionAllowed(permission) {
  return BROWSER_ALLOWED_PERMISSIONS.has(permission);
}

export function hardenGuestPreferences(webPreferences) {
  delete webPreferences.preload;
  Object.assign(webPreferences, {
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    contextIsolation: true,
    webviewTag: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    plugins: false,
  });
  return webPreferences;
}

export function browserGuestAllowed({ partition, src, projectIds } = {}) {
  if (!isBrowserPartition(partition)) return false;
  const projectId = partition.slice('persist:golemcode-browser-'.length);
  if (!Array.isArray(projectIds) || !projectIds.includes(projectId)) return false;
  return src === undefined || src === '' || allowedGuestUrl(src) !== null;
}
