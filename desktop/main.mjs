import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
import { open } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Chat, MAX_FILE_BYTES, MAX_FILES } from './chat.mjs';
import { externalUrl } from './links.mjs';
import { OpenCode } from './opencode.mjs';
import { nextZoomLevel, zoomAction } from './zoom.mjs';

const rendererPath = fileURLToPath(new URL('../dist/index.html', import.meta.url));
const preload = fileURLToPath(new URL('./preload.cjs', import.meta.url));
const devUrl = process.env.GOLEMCODE_DEV_URL ? new URL(process.env.GOLEMCODE_DEV_URL).href : undefined;
if (devUrl) app.setPath('userData', join(app.getPath('appData'), 'GolemCode-dev'));
app.setName('GolemCode');
if (!app.requestSingleInstanceLock()) app.exit(0);
const adapter = new OpenCode();
let window;
let chat;
let published;
let updateTimer;
let quitting = false;

function publish(state) {
  published = state;
  if (updateTimer) return;
  updateTimer = setTimeout(() => {
    updateTimer = undefined;
    if (window && !window.isDestroyed()) window.webContents.send('chat:state', published);
  }, 24);
}

function handle(name, action) {
  ipcMain.handle(name, async (event, value) => {
    if (
      event.sender !== window?.webContents ||
      event.senderFrame?.url !== (devUrl ?? pathToFileURL(rendererPath).href)
    ) {
      throw new Error('Unexpected application frame.');
    }
    try {
      return { data: await action(value) };
    } catch (error) {
      return { error: error.message || 'GolemCode could not complete that action.' };
    }
  });
}

async function pickFiles(limit) {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_FILES) throw new Error('Attach up to six files.');
  const result = await dialog.showOpenDialog(window, { properties: ['openFile', 'multiSelections'] });
  if (result.canceled) return [];
  if (result.filePaths.length > limit) throw new Error('Attach up to six files.');
  return Promise.all(
    result.filePaths.map(async (path) => {
      const file = await open(path, 'r');
      try {
        const stat = await file.stat();
        if (!stat.isFile()) throw new Error('Choose regular files.');
        if (stat.size > MAX_FILE_BYTES) throw new Error('Each file must be 5 MB or smaller.');
        const bytes = Buffer.alloc(MAX_FILE_BYTES + 1);
        let length = 0;
        while (length < bytes.length) {
          const { bytesRead } = await file.read(bytes, length, bytes.length - length);
          if (!bytesRead) break;
          length += bytesRead;
        }
        if (length > MAX_FILE_BYTES) throw new Error('Each file must be 5 MB or smaller.');
        return { name: basename(path), bytes: Uint8Array.from(bytes.subarray(0, length)) };
      } finally {
        await file.close();
      }
    }),
  );
}

function createWindow() {
  window = new BrowserWindow({
    title: 'GolemCode',
    width: 1040,
    height: 760,
    minWidth: 410,
    minHeight: 490,
    frame: false,
    show: false,
    backgroundColor: '#000000',
    webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('before-input-event', (event, input) => {
    const action = zoomAction(input);
    if (!action) return;
    event.preventDefault();
    window.webContents.setZoomLevel(nextZoomLevel(window.webContents.getZoomLevel(), action));
  });
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => {
    window = undefined;
  });
  if (process.env.GOLEMCODE_DEV_URL) window.loadURL(process.env.GOLEMCODE_DEV_URL);
  else window.loadFile(rendererPath);
}

void app
  .whenReady()
  .then(async () => {
    Menu.setApplicationMenu(null);
    chat = new Chat(adapter, join(app.getPath('userData'), 'chats.db'), app.getPath('home'), publish);
    await chat.init();
    handle('chat:snapshot', () => chat.snapshot());
    handle('chat:refresh', () => {
      if (chat.run) throw new Error('Stop the running turn before refreshing models.');
      adapter.close();
      return chat.refresh();
    });
    handle('chat:send', (input) => chat.send(input));
    handle('chat:queue-remove', (id) => chat.removeQueued(id));
    handle('chat:queue-edit', (input) => chat.editQueued(input.id, input));
    handle('chat:queue-send-now', (id) => chat.sendQueuedNow(id));
    handle('chat:queue-reorder', (input) => chat.reorderQueued(input.id, input.beforeId));
    handle('chat:queue-edit-start', (id) => chat.beginQueuedEdit(id));
    handle('chat:queue-edit-cancel', () => chat.cancelQueuedEdit());
    handle('chat:compact', (input) => chat.compact(input));
    handle('chat:background-compaction', (enabled) => chat.setBackgroundCompaction(enabled));
    handle('chat:follow-up-behavior', (value) => chat.setFollowUpBehavior(value));
    handle('chat:stop', () => chat.stop());
    handle('chat:reply', (input) => chat.reply(input));
    handle('chat:pick', (selection) => chat.pick(selection));
    handle('chat:permission', (level) => chat.setPermission(level));
    handle('chat:open', (id) => chat.open(id));
    handle('chat:remove', (id) => chat.remove(id));
    handle('chat:rename', (input) => chat.rename(input.id, input.title));
    handle('chat:recover-storage', () => chat.recoverStorage());
    handle('chat:pick-files', pickFiles);
    handle('projects:list', () => chat.listProjects());
    handle('projects:create', (input) => chat.createProject(input));
    handle('projects:rename', (input) => chat.renameProject(input?.id, input?.title));
    handle('projects:delete', (input) => chat.deleteProject(input?.id, { force: input?.force === true }));
    handle('projects:open', (id) => chat.openProject(id));
    handle('chat:folder', async () => {
      if (chat.run || chat.resumePending) throw new Error('Stop the running turn before changing workspaces.');
      const result = await dialog.showOpenDialog(window, {
        defaultPath: chat.current.directory,
        properties: ['openDirectory'],
      });
      if (!result.canceled && result.filePaths[0] !== chat.current.directory) chat.open(null, result.filePaths[0]);
    });
    handle('window:control', (action) => {
      if (action === 'minimize') window.minimize();
      if (action === 'maximize') window.isMaximized() ? window.unmaximize() : window.maximize();
      if (action === 'close') window.close();
    });
    handle('shell:open', (url) => shell.openExternal(externalUrl(url)));

    createWindow();
    void chat.refresh();
  })
  .catch((error) => {
    console.error(error.message);
    app.quit();
  });

app.on('activate', () => {
  if (!window) createWindow();
});
app.on('second-instance', () => {
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.focus();
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', (event) => {
  if (quitting) return;
  event.preventDefault();
  quitting = true;
  if (chat?.run?.accepted && chat.run.kind !== 'compaction') {
    chat.finish(chat.run, 'stopped', 'GolemCode closed before this turn finished.');
  }
  chat?.close();
  adapter.close();
  app.quit();
});
