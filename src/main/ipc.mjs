import { app, clipboard, dialog, ipcMain, shell } from 'electron';
import { clearBrowserPartition } from './browser.mjs';
import { externalUrl } from './links.mjs';
import { pickFiles } from './files.mjs';
import { browseProjectFolders } from './projectFolders.mjs';
import { currentWorkspaceRoot, listEditorDirectory, readEditorFile } from './editorFiles.mjs';
import { readWorkspaceImage } from './workspaceImages.mjs';
import { readToolImage } from './toolImages.mjs';

function readyProviderVersion(providers, instanceId) {
  const list = Array.isArray(providers) ? providers : [];
  const provider = list.find((entry) => entry?.instanceId === instanceId && entry.status === 'ready');
  return typeof provider?.version === 'string' && provider.version ? provider.version : null;
}

export function registerIpc({ getWindow, getChat, getAdapter, getSpeech, getUsage, browser, trustedUrl, closeGate }) {
  const handle = (name, action) => {
    ipcMain.handle(name, async (event, value) => {
      if (event.sender !== getWindow()?.webContents || event.senderFrame?.url !== trustedUrl) {
        throw new Error('Unexpected application frame.');
      }
      try {
        return { data: await action(value) };
      } catch (error) {
        return { error: error.message || 'GolemCode could not complete that action.' };
      }
    });
  };

  handle('chat:snapshot', () => getChat().snapshot());
  handle('chat:refresh', () => {
    const chat = getChat();
    if (chat.hasActiveRuns()) throw new Error('Stop the running turn before refreshing models.');
    getAdapter().close();
    return chat.refresh();
  });
  handle('workflow:get', (id) => getChat().workflow.view(id));
  for (const action of ['getDefinition', 'saveDefinition', 'deleteDefinition', 'discardDraft']) {
    handle('workflow:' + action, (input) => {
      const chat = getChat();
      if (
        !input.projectId ||
        input.projectId !== chat.currentProjectId ||
        !chat.store ||
        chat.readOnlyRecords ||
        chat.closing
      )
        throw Error('Project unavailable.');
      const lib = chat.store.library;
      if (action === 'getDefinition') return lib.get(input.projectId, input.id);
      let state;
      if (input.runId) {
        if (chat.targetRecord(input.chatId).projectId !== input.projectId) throw Error('Wrong project.');
        state = chat.workflow.read(input.chatId);
        if (state.draft?.runId !== input.runId) throw Error('Draft changed.');
      }
      let result;
      // Publish the new definition and consume its authoring draft atomically.
      const consume = state && action !== 'deleteDefinition';
      if (consume) chat.store.db.exec('BEGIN');
      try {
        if (action === 'saveDefinition') result = lib.save(input);
        if (action === 'deleteDefinition') lib.remove(input);
        if (consume) {
          chat.store.writeWorkflow(input.chatId, state.version, { ...state, draft: null });
          chat.store.db.exec('COMMIT');
        }
      } catch (error) {
        if (consume) chat.store.db.exec('ROLLBACK');
        throw error;
      }
      chat.emit();
      return result;
    });
  }
  handle('workflow:start', (input) => {
    if (input.mode !== 'create' && !(input.mode === 'implement' && input.workflowId))
      throw Error('Choose a project workflow.');
    return getChat().workflow.start(input);
  });
  handle('workflow:action', (input) => getChat().workflow.action(input));

  handle('chat:send', (input) => getChat().send(input));
  handle('chat:queue-remove', (input) => getChat().removeQueued(input?.id, input?.chatId));
  handle('chat:queue-edit', (input) => getChat().editQueued(input?.id, input, input?.chatId));
  handle('chat:queue-send-now', (input) => getChat().sendQueuedNow(input?.id, input?.chatId));
  handle('chat:queue-reorder', (input) => getChat().reorderQueued(input?.id, input?.beforeId, input?.chatId));
  handle('chat:queue-edit-start', (input) => getChat().beginQueuedEdit(input?.id, input?.chatId));
  handle('chat:queue-edit-cancel', (input) => getChat().cancelQueuedEdit(input?.chatId));
  handle('chat:compact', (input) => getChat().compact(input?.selection, input?.chatId));
  handle('chat:background-compaction', (enabled) => getChat().setBackgroundCompaction(enabled));
  handle('chat:provider-enabled', (input) => getChat().setProviderEnabled(input));
  handle('chat:new-thread-default', (value) => getChat().setNewThreadDefault(value));
  handle('chat:follow-up-behavior', (value) => getChat().setFollowUpBehavior(value));
  handle('chat:agent-poke', (input) => getChat().setAgentPoke(input));
  handle('chat:stop', (input) => getChat().stop(input?.chatId));
  handle('chat:reply', (input) => getChat().reply(input));
  handle('chat:pick', (input) => getChat().pick(input?.selection, input?.chatId));
  handle('chat:permission', (input) => getChat().setPermission(input?.level, input?.chatId));
  handle('chat:open', (id) => getChat().open(id));
  handle('chat:search', (input) => getChat().searchChats(input));
  handle('chat:remove', (id) => getChat().remove(id));
  handle('chat:rename', (input) => getChat().rename(input.id, input.title));
  handle('chat:update-thread-summary', (id) => getChat().updateThreadSummary(id));
  handle('chat:workspace-changes', (id) => getChat().workspaceChangeDetails(id));
  handle('chat:recover-storage', () => getChat().recoverStorage());
  handle('chat:pick-files', (limit) => pickFiles(getWindow(), limit));
  handle('chat:media', (id) => getChat().media(id));
  handle('chat:tool-image', (input) => readToolImage(getChat(), input));
  handle('chat:workspace-image', (input) => {
    const chat = getChat();
    const root = chat.activeRecord?.()?.directory ?? currentWorkspaceRoot(chat);
    return readWorkspaceImage(root, input?.path);
  });
  handle('editor:read', (input) => readEditorFile(currentWorkspaceRoot(getChat()), input?.path));
  handle('editor:list', (input) => listEditorDirectory(currentWorkspaceRoot(getChat()), input?.path ?? ''));
  handle('agents:spawn', (input) => getChat().spawnAgent(input));
  handle('agents:select', (id) => getChat().selectAgent(id ?? null));
  handle('agents:stop', (id) => getChat().stopAgent(id));
  handle('agents:handoff', (id) => getChat().handoffAgent(id));
  handle('agents:remove', (id) => getChat().removeAgent(id));
  handle('projects:list', () => getChat().listProjects());
  handle('projects:browse-folders', (path) => browseProjectFolders(path, app.getPath('home')));
  handle('projects:pick-folder', async (directory) => {
    const chat = getChat();
    const result = await dialog.showOpenDialog(getWindow(), {
      defaultPath: typeof directory === 'string' ? directory : chat.current.directory,
      properties: ['openDirectory'],
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  handle('projects:create', (input) => getChat().createProject(input));
  handle('projects:new-chat', (projectId) => getChat().newChat(projectId));
  handle('projects:delete', async (input) => {
    const result = getChat().deleteProject(input?.id, { force: input?.force === true });
    if (typeof result?.id === 'string') void clearBrowserPartition(result.id);
    return result;
  });
  handle('projects:open', (id) => getChat().openProject(id));
  handle('workspace:browser-bind', (input) => browser.bind(input));
  handle('workspace:browser-update', (input) => getChat().updateBrowser(input));
  handle('workspace:browser-tab-new', (input) => getChat().newBrowserTab(input));
  handle('workspace:browser-tab-activate', (tabId) => getChat().activateBrowserTab(tabId));
  handle('workspace:browser-tab-close', (tabId) => getChat().closeBrowserTab(tabId));
  handle('workspace:browser-tab-navigate', (input) => getChat().navigateBrowserTab(input));
  handle('workspace:browser-tab-title', (input) => getChat().setBrowserTabTitle(input));
  handle('workspace:pane-focus', (paneId) => getChat().focusWorkspacePane(paneId));
  handle('workspace:thread-open', (threadId) => getChat().openWorkspaceThread(threadId));
  handle('workspace:pane-split', (input) => getChat().splitWorkspacePane(input?.paneId ?? input?.id, input?.direction));
  handle('workspace:pane-selection', (input) =>
    getChat().setWorkspacePaneSelection(input?.paneId ?? input?.id, input?.selection),
  );
  handle('workspace:thread-new', () => getChat().newThreadPane());
  handle('workspace:pane-close', (paneId) => getChat().closeWorkspacePane(paneId));
  handle('workspace:pane-reset', (paneId) => getChat().resetWorkspacePane(paneId));
  handle('workspace:split-resize', (input) =>
    getChat().resizeWorkspaceSplit(input?.splitId ?? input?.id, input?.ratio),
  );
  handle('workspace:thread-send', (input) => getChat().sendNewThread(input));
  handle('app:info', () => {
    const providers = getChat().providers;
    return {
      appVersion: app.getVersion(),
      electronVersion: process.versions.electron,
      opencodeVersion: readyProviderVersion(providers, 'opencode'),
      codexVersion: readyProviderVersion(providers, 'codex'),
    };
  });
  handle('usage:summary', (input) =>
    getUsage().summary(input && typeof input === 'object' && !Array.isArray(input) ? input : {}),
  );
  handle('usage:limits', (input) =>
    getUsage().limits(input && typeof input === 'object' && !Array.isArray(input) ? input : {}),
  );
  handle('voice:status', () => getSpeech().status());
  handle('voice:update', (input) => getSpeech().update(input));
  handle('voice:download', (modelId) => getSpeech().startDownload(modelId));
  handle('voice:cancel-download', () => getSpeech().cancelDownload());
  handle('voice:transcribe', (pcm) => getSpeech().transcribe(pcm));
  handle('window:control', (action) => {
    const window = getWindow();
    if (action === 'minimize') window.minimize();
    if (action === 'maximize') window.isMaximized() ? window.unmaximize() : window.maximize();
    if (action === 'close') window.close();
  });
  handle('clipboard:write', async (text) => {
    if (typeof text !== 'string') throw new Error('Clipboard text must be a string.');
    // Electron 45+ clipboard.writeText resolves once the OS clipboard is committed.
    await clipboard.writeText(text);
    return true;
  });

  // Renderer's answer to an 'app:close-request' (unsaved-work dialog).
  ipcMain.on('app:close-decision', (event, allow) => {
    const window = getWindow();
    if (event.sender !== window?.webContents || event.senderFrame?.url !== trustedUrl) return;
    const result = closeGate.resolve(allow === true);
    if (result.close && window && !window.isDestroyed()) window.close();
  });
  handle('shell:open', (url) => shell.openExternal(externalUrl(url)));
}
