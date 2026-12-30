import { app, session, shell } from 'electron';
import { allowedGuestUrl, browserPartition, browserUserAgent } from '../shared/browser.js';
import { browserGuestAllowed, browserPermissionAllowed, hardenGuestPreferences } from './browserPolicy.mjs';

const configuredPartitions = new Set();

export function configureBrowserSession(partition) {
  if (configuredPartitions.has(partition)) return;
  configuredPartitions.add(partition);
  const browserSession = session.fromPartition(partition);
  browserSession.setUserAgent(browserUserAgent(app.userAgentFallback));
  browserSession.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(browserPermissionAllowed(permission));
  });
  browserSession.setPermissionCheckHandler((_contents, permission) => browserPermissionAllowed(permission));
  browserSession.setDevicePermissionHandler?.(() => false);
}

export function attachBrowserGuards(window, { getChat }) {
  window.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    const projectIds = (getChat()?.projects ?? [])
      .map((project) => project?.id)
      .filter((id) => typeof id === 'string');
    if (
      !browserGuestAllowed({ partition: params.partition, src: params.src, projectIds })
    ) {
      event.preventDefault();
      return;
    }
    hardenGuestPreferences(webPreferences);
    configureBrowserSession(params.partition);
  });

  window.webContents.on('did-attach-webview', (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      const target = allowedGuestUrl(url);
      if (target && target !== 'about:blank') void shell.openExternal(target);
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event, url) => {
      if (!allowedGuestUrl(url)) event.preventDefault();
    });
    contents.on('will-redirect', (event, url) => {
      if (!allowedGuestUrl(url)) event.preventDefault();
    });
  });
}

export async function clearBrowserPartition(projectId) {
  const partition = browserPartition(projectId);
  if (!partition) return;
  try {
    const browserSession = session.fromPartition(partition);
    await browserSession.clearStorageData();
    await browserSession.clearCache();
  } catch {
    /* Best-effort cleanup when the profile is unavailable. */
  }
}
