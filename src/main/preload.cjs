const { contextBridge, ipcRenderer } = require('electron');

const call = async (name, value) => {
  const result = await ipcRenderer.invoke(name, value);
  if (result.error) throw new Error(result.error);
  return result.data;
};

contextBridge.exposeInMainWorld('golem', {
  snapshot: () => call('chat:snapshot'),
  refresh: () => call('chat:refresh'),
  workflow: {
    get: (id) => call('workflow:get', id),
    getDefinition: (input) => call('workflow:getDefinition', input),
    saveDefinition: (input) => call('workflow:saveDefinition', input),
    deleteDefinition: (input) => call('workflow:deleteDefinition', input),
    discardDraft: (input) => call('workflow:discardDraft', input),
    start: (input) => call('workflow:start', input),
    action: (input) => call('workflow:action', input),
  },
  send: (input) => call('chat:send', input),
  removeQueued: (id, chatId) => call('chat:queue-remove', { id, chatId }),
  editQueued: (id, input, chatId) => call('chat:queue-edit', { id, ...input, chatId }),
  sendQueuedNow: (id, chatId) => call('chat:queue-send-now', { id, chatId }),
  reorderQueued: (id, beforeId, chatId) => call('chat:queue-reorder', { id, beforeId, chatId }),
  beginQueuedEdit: (id, chatId) => call('chat:queue-edit-start', { id, chatId }),
  cancelQueuedEdit: (chatId) => call('chat:queue-edit-cancel', { chatId }),
  compact: (selection, chatId) => call('chat:compact', { selection, chatId }),
  backgroundCompaction: (enabled) => call('chat:background-compaction', enabled),
  setProviderEnabled: (input) => call('chat:provider-enabled', input),
  setNewThreadDefault: (value) => call('chat:new-thread-default', value),
  setFollowUpBehavior: (value) => call('chat:follow-up-behavior', value),
  agentPoke: (input) => call('chat:agent-poke', input),
  stop: (chatId) => call('chat:stop', { chatId }),
  reply: (input) => call('chat:reply', input),
  pick: (selection, chatId) => call('chat:pick', { selection, chatId }),
  permission: (level, chatId) => call('chat:permission', { level, chatId }),
  open: (id) => call('chat:open', id),
  searchChats: (input) => call('chat:search', input),
  remove: (id) => call('chat:remove', id),
  rename: (id, title) => call('chat:rename', { id, title }),
  updateThreadSummary: (id) => call('chat:update-thread-summary', id),
  workspaceChanges: (id) => call('chat:workspace-changes', id),
  recoverStorage: () => call('chat:recover-storage'),
  pickFiles: (limit) => call('chat:pick-files', limit),
  media: (id) => call('chat:media', id),
  toolImage: (chatId, turnId, itemId) => call('chat:tool-image', { chatId, turnId, itemId }),
  workspaceImage: (path) => call('chat:workspace-image', { path }),
  editor: {
    read: (path) => call('editor:read', { path }),
    list: (path = '') => call('editor:list', { path }),
  },
  agents: {
    spawn: (input) => call('agents:spawn', input),
    select: (id) => call('agents:select', id),
    stop: (id) => call('agents:stop', id),
    handoff: (id) => call('agents:handoff', id),
    remove: (id) => call('agents:remove', id),
  },
  app: {
    info: () => call('app:info'),
    onCloseRequest: (handler) => {
      const listener = () => handler();
      ipcRenderer.on('app:close-request', listener);
      return () => ipcRenderer.off('app:close-request', listener);
    },
    closeDecision: (allow) => ipcRenderer.send('app:close-decision', allow),
  },
  usage: {
    summary: (input) => call('usage:summary', input),
    limits: (input) => call('usage:limits', input),
  },
  voice: {
    status: () => call('voice:status'),
    update: (input) => call('voice:update', input),
    download: (modelId) => call('voice:download', modelId),
    cancelDownload: () => call('voice:cancel-download'),
    transcribe: (pcm) => call('voice:transcribe', pcm),
    subscribe: (callback) => {
      const listener = (_event, state) => callback(state);
      ipcRenderer.on('voice:state', listener);
      return () => ipcRenderer.off('voice:state', listener);
    },
  },
  projects: {
    list: () => call('projects:list'),
    browseFolders: (path) => call('projects:browse-folders', path),
    pickFolder: (directory) => call('projects:pick-folder', directory),
    create: (input) => call('projects:create', input),
    newChat: (projectId) => call('projects:new-chat', projectId),
    remove: (input) => call('projects:delete', input),
    open: (id) => call('projects:open', id),
  },
  workspace: {
    bindBrowserTab: (input) => call('workspace:browser-bind', input),
    updateBrowser: (patch) => call('workspace:browser-update', patch),
    newBrowserTab: (input) => call('workspace:browser-tab-new', input),
    activateBrowserTab: (tabId) => call('workspace:browser-tab-activate', tabId),
    closeBrowserTab: (tabId) => call('workspace:browser-tab-close', tabId),
    navigateBrowserTab: (input) => call('workspace:browser-tab-navigate', input),
    setBrowserTabTitle: (input) => call('workspace:browser-tab-title', input),
    focusPane: (paneId) => call('workspace:pane-focus', paneId),
    openThread: (threadId) => call('workspace:thread-open', threadId),
    splitPane: (paneId, direction) => call('workspace:pane-split', { paneId, direction }),
    setPaneSelection: (paneId, selection) => call('workspace:pane-selection', { paneId, selection }),
    newThread: () => call('workspace:thread-new'),
    closePane: (paneId) => call('workspace:pane-close', paneId),
    resetPane: (paneId) => call('workspace:pane-reset', paneId),
    resizeSplit: (splitId, ratio) => call('workspace:split-resize', { splitId, ratio }),
    sendThread: (input) => call('workspace:thread-send', input),
  },
  window: (action) => call('window:control', action),
  copyText: (text) => call('clipboard:write', text),
  openExternal: (url) => call('shell:open', url),
  subscribe: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('chat:state', listener);
    return () => ipcRenderer.off('chat:state', listener);
  },
});
