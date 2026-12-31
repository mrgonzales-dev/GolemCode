import { BrowserWindow } from 'electron';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { allowRendererPermission } from './permissions.mjs';
import { nextZoomLevel, zoomAction } from './zoom.mjs';

const rendererPath = fileURLToPath(new URL('../../dist/index.html', import.meta.url));
export const appIcon = fileURLToPath(new URL('../renderer/public/golem-logo.png', import.meta.url));
const preload = fileURLToPath(new URL('./preload.cjs', import.meta.url));

export function rendererUrl() {
  const devUrl = process.env.GOLEMCODE_DEV_URL ? new URL(process.env.GOLEMCODE_DEV_URL).href : undefined;
  return devUrl ?? pathToFileURL(rendererPath).href;
}

export function createWindow() {
  const window = new BrowserWindow({
    title: 'GolemCode',
    icon: appIcon,
    width: 1040,
    height: 760,
    minWidth: 410,
    minHeight: 490,
    frame: false,
    show: false,
    backgroundColor: '#000000',
    webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: true },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  const trustedUrl = rendererUrl();
  const speechSession = window.webContents.session;
  speechSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const requestingUrl = details?.requestingUrl || webContents.getURL();
    callback(webContents === window.webContents && allowRendererPermission(permission, requestingUrl, trustedUrl));
  });
  speechSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    if (webContents !== window.webContents) return false;
    const requestingUrl = details?.requestingUrl || webContents.getURL() || requestingOrigin;
    return allowRendererPermission(permission, requestingUrl, trustedUrl);
  });
  window.webContents.on('before-input-event', (event, input) => {
    const action = zoomAction(input);
    if (!action) return;
    event.preventDefault();
    window.webContents.setZoomLevel(nextZoomLevel(window.webContents.getZoomLevel(), action));
  });
  window.once('ready-to-show', () => window.show());
  if (process.env.GOLEMCODE_DEV_URL) window.loadURL(process.env.GOLEMCODE_DEV_URL);
  else window.loadFile(rendererPath);
  return window;
}
