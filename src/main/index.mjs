import { app, Menu } from 'electron';
import { join } from 'node:path';
import { Chat } from '../engine/chat/index.mjs';
import { McpService } from '../engine/mcp/index.mjs';
import { registerMcpTools } from '../engine/mcp/tools.mjs';
import { ProviderRegistry } from '../engine/providers/registry.mjs';
import { CodexProvider } from '../engine/providers/codex/index.mjs';
import { OpenCodeProvider } from '../engine/providers/opencode/index.mjs';
import { resolveCodexUsageDirs } from '../engine/providers/codex/usage.mjs';
import { resolveOpenCodeDataDirs } from '../engine/providers/opencode/usage.mjs';
import { attachBrowserGuards, createBrowserBridge } from './browser.mjs';
import { registerIpc } from './ipc.mjs';
import { SpeechService } from './speech/service.mjs';
import { UsageService } from './usage/service.mjs';
import { appIcon, createWindow, rendererUrl } from './window.mjs';
import { CloseGate } from './closeGate.mjs';

const devUrl = process.env.GOLEMCODE_DEV_URL ? new URL(process.env.GOLEMCODE_DEV_URL).href : undefined;
if (devUrl) app.setPath('userData', join(app.getPath('appData'), 'GolemCode-dev'));
app.setName('GolemCode');
app.whenReady().then(() => app.dock?.setIcon(appIcon));
if (!app.requestSingleInstanceLock()) app.exit(0);
const adapter = new ProviderRegistry([new OpenCodeProvider(), new CodexProvider()]);
let window;
let chat;
let mcp;
let speech;
let usage;
let published;
let updateTimer;
let quitting = false;
const closeGate = new CloseGate();

function publish(state) {
  published = state;
  if (updateTimer) return;
  updateTimer = setTimeout(() => {
    updateTimer = undefined;
    if (window && !window.isDestroyed()) window.webContents.send('chat:state', published);
  }, 24);
}

function openWindow() {
  window = createWindow();
  attachBrowserGuards(window, { getChat: () => chat });
  window.on('close', (event) => {
    const attempt = closeGate.attempt();
    if (!attempt.block) return;
    event.preventDefault();
    if (attempt.notify && window && !window.isDestroyed()) {
      window.webContents.send('app:close-request');
    }
  });
  window.webContents.on('did-finish-load', () => closeGate.resetPending());
  window.on('closed', () => {
    window = undefined;
  });
}

void app
  .whenReady()
  .then(async () => {
    Menu.setApplicationMenu(null);
    mcp = new McpService({ version: app.getVersion() });
    await mcp.start();
    chat = new Chat(adapter, join(app.getPath('userData'), 'chats.db'), app.getPath('home'), publish, mcp);
    const browser = createBrowserBridge({ getWindow: () => window, getChat: () => chat });
    registerMcpTools(mcp, { chat, browser });
    await chat.init();
    speech = new SpeechService({
      modelsDir: join(app.getPath('userData'), 'speech-models'),
      settingsPath: join(app.getPath('userData'), 'voice.json'),
      onChange: (status) => {
        if (window && !window.isDestroyed()) window.webContents.send('voice:state', status);
      },
    });
    speech.init();
    usage = new UsageService({
      roots: resolveOpenCodeDataDirs(process.env),
      codexRoots: resolveCodexUsageDirs(process.env),
      ratesPath: join(app.getPath('userData'), 'usage-rates.json'),
      readCodexLimits: () => adapter.route('usageLimits', { instanceId: 'codex' }),
    });
    registerIpc({
      getWindow: () => window,
      getChat: () => chat,
      getAdapter: () => adapter,
      getSpeech: () => speech,
      getUsage: () => usage,
      browser,
      trustedUrl: rendererUrl(),
      closeGate,
    });
    openWindow();
    void chat.refresh();
  })
  .catch((error) => {
    console.error(error.message);
    app.quit();
  });

app.on('activate', () => {
  if (!window) openWindow();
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
  // Give the renderer its unsaved-work check before tearing down the engine.
  if (window && !window.isDestroyed()) {
    window.close();
    return;
  }
  quitting = true;
  try {
    chat?.interruptForClose();
    chat?.close();
    speech?.dispose();
    adapter.close();
    void mcp?.close();
  } catch (error) {
    console.error('Error during shutdown:', error);
  } finally {
    app.quit();
  }
});
