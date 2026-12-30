import { useMemo } from 'react';
import { CircleAlert, X } from 'lucide-react';
import { focusedPaneIdOf } from '../lib/workspacePanes.js';
import { IconButton } from './IconButton.jsx';
import { WorkspaceSplit } from './WorkspaceSplit.jsx';
import { WorkspaceTabBar } from './WorkspaceTabBar.jsx';

export function WorkspacePanes({
  project,
  layout,
  threads,
  snapshot,
  drafts,
  questionDrafts,
  voice,
  voiceActiveKey,
  dictationShortcut,
  error,
  onDismissError,
  onRetryConnection,
  onRecoverStorage,
  onActivateTab,
  onFocusPane,
  onNewTab,
  onCloseTab,
  onRenameTab,
  onSplitPane,
  onClosePane,
  onResetPane,
  onResizeSplit,
  onMaximizePane,
  onOpenSettings,
  onOpenFile,
  onRenameThread,
  onRemoveThread,
  onUpdateThreadSummary,
  onVoiceFocus,
  onError,
}) {
  const threadsById = useMemo(() => {
    if (threads instanceof Map) return threads;
    const list = Array.isArray(threads) ? threads : (snapshot?.workspace?.threads ?? []);
    return new Map((list ?? []).filter((thread) => thread?.id).map((thread) => [thread.id, thread]));
  }, [threads, snapshot?.workspace?.threads]);

  const tabs = Array.isArray(layout?.tabs) ? layout.tabs : [];
  const activeTab = tabs.find((tab) => tab.id === layout?.activeTabId) ?? tabs[0] ?? null;
  const noticeText = error || snapshot?.error || snapshot?.storageError || '';

  return (
    <section className="workspace-panes" aria-label="Workspace panes">
      {noticeText && (
        <div className="notice workspace-notice" role="alert">
          <CircleAlert size={14} aria-hidden="true" />
          <span>{noticeText}</span>
          {snapshot?.connection === 'offline' && (
            <button className="notice-action" type="button" onClick={() => onRetryConnection?.()}>
              Retry
            </button>
          )}
          {snapshot?.storageRecoverable && (
            <button
              className="notice-action"
              type="button"
              title="The unreadable file is kept as a backup"
              onClick={() => onRecoverStorage?.()}
            >
              Start fresh
            </button>
          )}
          {onDismissError && (
            <IconButton label="Dismiss notice" onClick={onDismissError}>
              <X size={14} />
            </IconButton>
          )}
        </div>
      )}
      {layout && (
        <WorkspaceTabBar
          layout={layout}
          threadsById={threadsById}
          onActivateTab={onActivateTab}
          onRenameTab={onRenameTab}
          onNewTab={onNewTab}
          onCloseTab={onCloseTab}
        />
      )}
      {activeTab && (
        <WorkspaceSplit
          key={activeTab.id}
          node={activeTab.layout}
          tabId={activeTab.id}
          activeTabId={layout.activeTabId}
          focusedPaneId={focusedPaneIdOf(layout)}
          threadsById={threadsById}
          project={project}
          snapshot={snapshot}
          drafts={drafts}
          questionDrafts={questionDrafts}
          voice={voice}
          voiceActiveKey={voiceActiveKey}
          dictationShortcut={dictationShortcut}
          onFocusPane={onFocusPane}
          onSplitPane={onSplitPane}
          onClosePane={onClosePane}
          onResetPane={onResetPane}
          onResizeSplit={onResizeSplit}
          onMaximizePane={onMaximizePane}
          onOpenSettings={onOpenSettings}
          onOpenFile={onOpenFile}
          onRenameThread={onRenameThread}
          onRemoveThread={onRemoveThread}
          onUpdateThreadSummary={onUpdateThreadSummary}
          onVoiceFocus={onVoiceFocus}
          onError={onError}
        />
      )}
    </section>
  );
}
