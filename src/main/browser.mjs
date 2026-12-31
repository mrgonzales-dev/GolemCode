import { ensureBrowserState } from '../engine/chat/browser.mjs';
import { app, session, shell, webContents } from 'electron';
import { allowedGuestUrl, browserPartition, browserUserAgent } from '../shared/browser.js';
import { browserGuestAllowed, browserPermissionAllowed, hardenGuestPreferences } from './browserPolicy.mjs';

const configuredPartitions = new Set();
const guestLoadErrors = new WeakSet();

export function createBrowserBridge({ getWindow, getChat }) {
  const projects = new Map();

  function guest(projectId, tabId) {
    if (getChat().currentProjectId !== projectId) return undefined;
    const contents = projects.get(projectId)?.get(tabId);
    if (contents && !contents.isDestroyed() && contents.hostWebContents === getWindow()?.webContents) {
      return contents;
    }
  }

  function loadedGuest(projectId, tab) {
    const contents = guest(projectId, tab.id);
    if (
      !contents ||
      guestLoadErrors.has(contents) ||
      contents.isLoadingMainFrame() ||
      !tab.url ||
      contents.getURL() !== tab.url
    ) {
      throw new Error('This tab has no loaded page. Check browser_status and select the tab in its project.');
    }
    return contents;
  }

  return {
    bind({ projectId, tabId, contentsId } = {}) {
      const chat = getChat();
      if (projectId !== chat.currentProjectId || !chat.projects.some((project) => project.id === projectId)) return;
      if (!ensureBrowserState(chat, projectId).tabs.some((tab) => tab.id === tabId)) return;
      const partition = browserPartition(projectId);
      const contents = Number.isInteger(contentsId) ? webContents.fromId(contentsId) : undefined;
      if (
        !partition ||
        !contents ||
        contents.getType() !== 'webview' ||
        contents.hostWebContents !== getWindow()?.webContents ||
        contents.session !== session.fromPartition(partition)
      )
        return;

      let tabs = projects.get(projectId);
      if (!tabs) {
        tabs = new Map();
        projects.set(projectId, tabs);
      }
      if (tabs.get(tabId) === contents) return;
      tabs.set(tabId, contents);
      contents.once('destroyed', () => {
        if (tabs.get(tabId) === contents) tabs.delete(tabId);
        if (!tabs.size && projects.get(projectId) === tabs) projects.delete(projectId);
      });
    },
    status(projectId, tabId, url) {
      const contents = guest(projectId, tabId);
      if (!contents) return 'unloaded';
      if (contents.isLoadingMainFrame()) return 'loading';
      if (guestLoadErrors.has(contents)) return 'failed';
      return contents.getURL() === url ? 'ready' : 'unloaded';
    },
    async read(projectId, tab) {
      const contents = loadedGuest(projectId, tab);
      return contents.executeJavaScriptInIsolatedWorld(1001, [
        {
          code: `(() => {
          if (location.href !== ${JSON.stringify(tab.url)}) throw new Error('The page changed.');
          const links = [];
          for (const link of document.querySelectorAll('a[href]')) {
            if (!link.getClientRects().length || !/^https?:/.test(link.href)) continue;
            links.push({ text: link.innerText.trim().slice(0, 200), url: link.href.slice(0, 2048) });
            if (links.length === 40) break;
          }
          const text = document.body?.innerText ?? '';
          return {
            url: location.href,
            title: document.title.slice(0, 200),
            text: text.slice(0, 16000),
            truncated: text.length > 16000,
            links,
          };
        })()`,
        },
      ]);
    },
    async click(projectId, tab, selector) {
      const contents = loadedGuest(projectId, tab);
      return contents.executeJavaScriptInIsolatedWorld(1001, [
        {
          code: `(() => {
          if (location.href !== ${JSON.stringify(tab.url)}) throw new Error('The page changed.');
          const matches = [...document.querySelectorAll(${JSON.stringify(selector)})].filter(
            (element) => element.getClientRects().length && getComputedStyle(element).visibility === 'visible',
          );
          const [element] = matches;
          if (matches.length !== 1 || !(element instanceof HTMLElement) || element.matches(':disabled')) {
            throw new Error('Selector must match exactly one visible, enabled HTML element.');
          }
          element.click();
          return { clicked: true };
        })()`,
        },
      ]);
    },
  };
}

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
    const projectIds = (getChat()?.projects ?? []).map((project) => project?.id).filter((id) => typeof id === 'string');
    if (!browserGuestAllowed({ partition: params.partition, src: params.src, projectIds })) {
      event.preventDefault();
      return;
    }
    hardenGuestPreferences(webPreferences);
    configureBrowserSession(params.partition);
  });

  window.webContents.on('did-attach-webview', (_event, contents) => {
    contents.on('did-start-navigation', (_event, _url, inPlace, isMainFrame) => {
      if (isMainFrame && !inPlace) guestLoadErrors.delete(contents);
    });
    contents.on('did-fail-load', (_event, errorCode, _description, _url, isMainFrame) => {
      if (isMainFrame && errorCode !== -3) guestLoadErrors.add(contents);
    });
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
