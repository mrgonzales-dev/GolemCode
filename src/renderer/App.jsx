import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  CircleAlert,
  CornerUpRight,
  FileText,
  ListPlus,
  Paperclip,
  Pencil,
  Square,
  X,
} from 'lucide-react';
import { AgentBar } from './components/AgentBar.jsx';
import { AgentsCard } from './components/AgentsCard.jsx';
import { BrailleSpinner } from './components/BrailleSpinner.jsx';
import { IconButton } from './components/IconButton.jsx';
import { ModelPicker, modelKey } from './components/ModelPicker.jsx';
import { ProjectSidebar } from './components/sidebar/ProjectSidebar.jsx';
import { QueuedMessages } from './components/QueuedMessages.jsx';
import { SlashCommandMenu } from './components/SlashCommandMenu.jsx';
import { TimelineMinimap } from './components/TimelineMinimap.jsx';
import { TitleBar } from './components/TitleBar.jsx';
import { TurnView } from './components/TurnView.jsx';
import { useSidebarState } from './hooks/useSidebarState.js';
import { resolveComposerDispatch } from './lib/composerDispatch.js';
import { buildProjectSidebar } from './lib/projectSidebar.js';
import { matchSlashCommands, parseSlashCommand, parseSpawnCommand } from './lib/slashCommands.js';

const api = window.golem;
const modLabel = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
const snapshotActiveId = (value) => value?.activeAgent?.id ?? value?.current?.id ?? null;

export function App() {
  const [state, setState] = useState({
    history: [],
    drafts: [],
    projects: [],
    models: [],
    connection: 'connecting',
    agents: [],
    activeAgent: null,
    selectedAgentId: null,
  });
  const sidebar = useSidebarState();
  const sidebarRevealProject = sidebar.revealProject;
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState([]);
  const [localError, setLocalError] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [currentTurn, setCurrentTurn] = useState(-1);
  const [showScrollToEnd, setShowScrollToEnd] = useState(false);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [editingQueuedId, setEditingQueuedId] = useState(null);
  const queuedEditDraft = useRef(null);
  const editor = useRef(null);
  const scroll = useRef(null);
  const footer = useRef(null);
  const [composerSpace, setComposerSpace] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState(null);
  const [commandActive, setCommandActive] = useState(0);
  const [commandDismissed, setCommandDismissed] = useState(false);
  const composer = useRef(null);
  const atBottom = useRef(true);
  const scrollingToEnd = useRef(false);
  const scrollToEndTimer = useRef(null);
  const pinnedTop = useRef(0);
  const drafts = useRef(new Map());
  const dragDepth = useRef(0);
  const lastChat = useRef();
  const stateRef = useRef(null);
  const pickingFiles = useRef(false);
  const menuButton = useRef(null);
  const revealedInitial = useRef(false);
  const pinToBottom = useCallback(() => {
    const area = scroll.current;
    if (!area || !atBottom.current) return;
    area.scrollTop = area.scrollHeight;
    pinnedTop.current = area.scrollTop;
  }, []);
  const hideScrollToEndPill = useCallback(() => {
    clearTimeout(scrollToEndTimer.current);
    setShowScrollToEnd(false);
  }, []);
  const scheduleScrollToEndPill = useCallback(() => {
    clearTimeout(scrollToEndTimer.current);
    scrollToEndTimer.current = setTimeout(() => setShowScrollToEnd(true), 150);
  }, []);
  const thread = state.current;
  const activeAgent = state.activeAgent ?? null;
  const viewingAgent = Boolean(activeAgent);
  const current = activeAgent ?? thread;
  const hasTurns = Boolean(current?.turns.length);
  const sidebarModel = useMemo(
    () =>
      buildProjectSidebar({
        projects: state.projects ?? [],
        history: state.history ?? [],
        drafts: state.drafts ?? [],
        scopeProjectIds: sidebar.scopeProjectIds,
        collapsedProjectIds: sidebar.collapsedProjectIds,
        currentId: thread?.id ?? null,
      }),
    [state.projects, state.history, state.drafts, sidebar.scopeProjectIds, sidebar.collapsedProjectIds, thread?.id],
  );
  if (!state.busy && stopping) setStopping(false);
  const busy = state.busy || sending;
  const selection = current?.selection;
  const selected =
    state.models.find((model) => selection && modelKey(model) === modelKey(selection)) ??
    state.models.find((model) => model.isDefault) ??
    state.models[0];
  const variant =
    selected && selection && modelKey(selected) === modelKey(selection) && selected.variants.includes(selection.variant)
      ? selection.variant
      : '';
  const error = localError || state.error || state.storageError;
  const compaction = state.compaction?.status === 'completed' ? null : state.compaction;
  const compactionMessage =
    compaction?.message ??
    {
      running: 'Compacting context…',
      stopped: 'Compaction stopped.',
      failed: 'OpenCode could not compact this session.',
    }[compaction?.status];
  const commandPalette = commandQuery !== null;
  const commandMatches = matchSlashCommands(commandPalette ? commandQuery : text);
  const showCommands =
    !pickerOpen && editingQueuedId === null && (commandPalette || (!commandDismissed && commandMatches.length > 0));
  const commandIndex = Math.min(commandActive, Math.max(0, commandMatches.length - 1));
  const spawnCommand = parseSpawnCommand(text);
  const inlineCommand = spawnCommand ? 'spawn-agent' : parseSlashCommand(text);
  const running = Boolean(state.busy);
  const primaryAction = resolveComposerDispatch({
    running,
    canSteer: Boolean(state.canSteer),
    followUpBehavior: state.followUpBehavior ?? 'steer',
  });
  const actionLabel =
    primaryAction === 'steer' ? 'Steer message' : primaryAction === 'queue' ? 'Queue message' : 'Send message';
  const actionTitle =
    primaryAction === 'steer'
      ? `Steer message · ${modLabel}+Enter to queue`
      : primaryAction === 'queue'
        ? running && state.canSteer
          ? `Queue message · ${modLabel}+Enter to steer`
          : 'Queue message'
        : 'Send message';
  const hasContent = Boolean(text.trim() || attachments.length);
  const sendDisabled = sending || (!selected && !inlineCommand) || !hasContent;

  useEffect(() => {
    let changed = false;
    const update = (value) => {
      changed = true;
      stateRef.current = value;
      setState(value);
    };
    const unsubscribe = api.subscribe(update);
    api
      .snapshot()
      .then((value) => {
        if (!changed) update(value);
      })
      .catch((error) => setLocalError(error.message));
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const dismiss = (event) => {
      if (!menuButton.current?.contains(event.target)) setMenuOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [menuOpen]);

  useEffect(() => {
    if (revealedInitial.current || !state.currentProjectId || !(state.projects?.length > 0)) return;
    revealedInitial.current = true;
    sidebarRevealProject(state.currentProjectId);
  }, [state.currentProjectId, state.projects, sidebarRevealProject]);

  useEffect(() => {
    if (!current || current.id === lastChat.current) return;
    const previousChatId = lastChat.current;
    if (editingQueuedId && queuedEditDraft.current && previousChatId) {
      drafts.current.set(previousChatId, {
        text: queuedEditDraft.current.text,
        attachments: queuedEditDraft.current.attachments,
      });
    }
    if (editingQueuedId) void api.cancelQueuedEdit().catch(() => {});
    queuedEditDraft.current = null;
    setEditingQueuedId(null);
    lastChat.current = current.id;
    const draft = drafts.current.get(current.id);
    setText(draft?.text ?? '');
    setAttachments(draft?.attachments ?? []);
    setLocalError('');
    setMenuOpen(false);
    setCommandQuery(null);
    setCommandDismissed(false);
    setCommandActive(0);
    atBottom.current = true;
    scrollingToEnd.current = false;
    hideScrollToEndPill();
    setCurrentTurn(-1);
    editor.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-run only when the chat id changes, not on every turn update
  }, [current?.id]);

  useLayoutEffect(() => {
    if (atBottom.current) {
      pinToBottom();
      setCurrentTurn((current?.turns.length ?? 0) - 1);
    }
  }, [state, current, composerSpace, pinToBottom]);

  useEffect(() => () => clearTimeout(scrollToEndTimer.current), []);

  useEffect(() => {
    const area = footer.current;
    if (!area) return;
    const update = () => setComposerSpace(area.offsetHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(area);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const thread = scroll.current?.querySelector('.thread');
    if (!thread) return;
    const observer = new ResizeObserver(pinToBottom);
    observer.observe(thread);
    return () => observer.disconnect();
  }, [current?.id, hasTurns, pinToBottom]);

  useEffect(() => {
    const area = editor.current;
    if (!area) return;
    area.style.height = '0';
    area.style.height = Math.min(area.scrollHeight, 176) + 'px';
  }, [text]);

  async function run(action) {
    setLocalError('');
    try {
      await action();
    } catch (error) {
      setLocalError(error.message);
    }
  }

  function draft(value, files, remember = true) {
    setText(value);
    setAttachments(files);
    if (remember && current) {
      if (drafts.current.size > 50) drafts.current.delete(drafts.current.keys().next().value);
      drafts.current.set(current.id, { text: value, attachments: files });
    }
  }

  async function startQueuedEdit(item) {
    if (sending || editingQueuedId !== null) return;
    setLocalError('');
    try {
      await api.beginQueuedEdit(item.id);
    } catch (error) {
      setLocalError(error.message);
      return;
    }
    queuedEditDraft.current = { text, attachments };
    setEditingQueuedId(item.id);
    const files = (item.attachments ?? []).map((file) => ({ ...file, id: crypto.randomUUID() }));
    draft(item.text ?? '', files, false);
    requestAnimationFrame(() => editor.current?.focus());
  }

  function cancelQueuedEdit() {
    if (editingQueuedId === null) return;
    const previous = queuedEditDraft.current;
    queuedEditDraft.current = null;
    setEditingQueuedId(null);
    draft(previous?.text ?? '', previous?.attachments ?? []);
    void api.cancelQueuedEdit().catch((error) => setLocalError(error.message));
    requestAnimationFrame(() => editor.current?.focus());
  }

  async function saveQueuedEdit() {
    if (!editingQueuedId || sending) return;
    const previous = queuedEditDraft.current;
    setSending(true);
    setLocalError('');
    try {
      await api.editQueued(editingQueuedId, { text, attachments });
      queuedEditDraft.current = null;
      setEditingQueuedId(null);
      draft(previous?.text ?? '', previous?.attachments ?? []);
      requestAnimationFrame(() => editor.current?.focus());
    } catch (error) {
      setLocalError(error.message);
    } finally {
      setSending(false);
    }
  }

  async function addFiles(load, count) {
    if (pickingFiles.current) return;
    const limit = 6 - attachments.length;
    if (limit < 1 || count > limit) {
      setLocalError('Attach up to six files.');
      return;
    }
    pickingFiles.current = true;
    const id = current?.id;
    const remember = editingQueuedId === null;
    const latest = remember ? (drafts.current.get(id) ?? { text, attachments }) : { text, attachments };
    await run(async () => {
      const added = await load(limit);
      if (!added.length || snapshotActiveId(stateRef.current) !== id) return;
      if (latest.attachments.length + added.length > 6) throw new Error('Attach up to six files.');
      draft(
        latest.text,
        [...latest.attachments, ...added.map((file) => ({ ...file, id: crypto.randomUUID() }))],
        remember,
      );
    });
    pickingFiles.current = false;
  }

  function importFiles(files) {
    if (!files.length) return;
    void addFiles(
      () =>
        Promise.all(
          files.map(async (file) => {
            if (file.size > 5 * 1024 * 1024) throw new Error('Each file must be 5 MB or smaller.');
            return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
          }),
        ),
      files.length,
    );
  }

  async function send(alternate = false) {
    if (editingQueuedId) {
      await saveQueuedEdit();
      return;
    }
    if (inlineCommand) {
      await executeCommand(inlineCommand, false);
      return;
    }
    if (text.trim() === '/') {
      setCommandDismissed(false);
      return;
    }
    if (!selected || sending || (!text.trim() && !attachments.length)) return;
    const action = resolveComposerDispatch({
      running: Boolean(state.busy),
      canSteer: Boolean(state.canSteer),
      followUpBehavior: state.followUpBehavior ?? 'steer',
      alternate,
    });
    const submitted = { text, attachments };
    setSending(true);
    setMenuOpen(false);
    setLocalError('');
    atBottom.current = true;
    scrollingToEnd.current = false;
    hideScrollToEndPill();
    setCurrentTurn(-1);
    draft('', []);
    try {
      await api.send({
        text: submitted.text,
        attachments: submitted.attachments,
        model: { id: selected.id, providerID: selected.providerID, variant },
        mode: action === 'send' ? 'auto' : action,
      });
      requestAnimationFrame(() => editor.current?.focus());
    } catch (error) {
      setLocalError(error.message);
      if (!editor.current?.value) draft(submitted.text, submitted.attachments);
    } finally {
      setSending(false);
    }
  }

  async function stop() {
    if (stopping) return;
    setStopping(true);
    await run(() => api.stop());
    setStopping(false);
  }

  function commandUnavailable(id) {
    if (id === 'stop') return !busy ? 'No operation is running.' : stopping ? 'Stopping…' : '';
    if (id === 'spawn-agent') return viewingAgent ? 'Spawn new agents from the main thread.' : '';
    if (id === 'clear') return '';
    if (busy) return 'Stop the current operation first.';
    if (id === 'compact' && !current?.session) return 'Send a message before compacting.';
    if ((id === 'model' || id === 'compact') && !selected) return 'Choose an available model.';
    return '';
  }

  function dismissCommands(restoreFocus = false) {
    setCommandQuery(null);
    setCommandDismissed(true);
    if (restoreFocus) editor.current?.focus();
  }

  async function executeCommand(id, palette) {
    if (id === 'spawn-agent') {
      if (viewingAgent) {
        setLocalError('Spawn new agents from the main thread.');
        return;
      }
      if (attachments.length) {
        setLocalError('Remove attachments before spawning an agent.');
        return;
      }
      if (palette || !spawnCommand) {
        dismissCommands();
        draft('/spawn-agent ', []);
        requestAnimationFrame(() => editor.current?.focus());
        return;
      }
      if (!spawnCommand.query) {
        dismissCommands();
        draft('/spawn-agent ', []);
        requestAnimationFrame(() => editor.current?.focus());
        return;
      }
      if (!selected) {
        setLocalError('Choose an available model.');
        return;
      }
      const query = spawnCommand.query;
      const draftId = current?.id;
      setSending(true);
      await run(async () => {
        await api.agents.spawn({
          query,
          model: { id: selected.id, providerID: selected.providerID, variant },
        });
        if (draftId) drafts.current.delete(draftId);
        setText('');
        setAttachments([]);
        dismissCommands(true);
      });
      setSending(false);
      return;
    }
    const unavailable =
      palette || !attachments.length ? commandUnavailable(id) : 'Remove attachments before running this command.';
    if (unavailable) {
      setLocalError(unavailable);
      return;
    }
    if (id === 'stop') {
      dismissCommands(true);
      await stop();
      return;
    }
    if (id === 'model') {
      if (!palette) draft('', []);
      setLocalError('');
      dismissCommands();
      setPickerOpen(true);
      return;
    }
    setSending(true);
    await run(async () => {
      if (id === 'clear') {
        const previousId = state.current?.id;
        const nextId = await startNewChat(state.currentProjectId);
        if (previousId) drafts.current.delete(previousId);
        if (nextId) drafts.current.delete(nextId);
        setText('');
        setAttachments([]);
      } else {
        await api.compact({ id: selected.id, providerID: selected.providerID, variant });
        if (!palette) draft('', []);
      }
      dismissCommands(true);
    });
    setSending(false);
  }

  function commandKeys(event, palette) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return false;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dismissCommands(true);
      return true;
    }
    if (['ArrowDown', 'ArrowUp'].includes(event.key) && commandMatches.length) {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setCommandActive((commandIndex + step + commandMatches.length) % commandMatches.length);
      return true;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      const entry = commandMatches[commandIndex];
      if (entry) void executeCommand(entry.id, palette);
      return true;
    }
    return false;
  }

  async function startNewChat(projectId) {
    if (!projectId) return null;
    sidebar.revealProject(projectId);
    sidebar.expandProject(projectId);
    if (sidebar.isNarrow) sidebar.closeOverlay();
    await api.projects.newChat(projectId);
    const next = await api.snapshot();
    return next.current?.id ?? null;
  }

  function startSidebarNewChat(projectId) {
    if (!projectId) return;
    void run(() => startNewChat(projectId));
  }

  function openSidebarChat(chatId, projectId) {
    sidebar.revealProject(projectId);
    if (sidebar.isNarrow) sidebar.closeOverlay();
    void run(() => api.open(chatId));
  }

  function addProject() {
    void run(async () => {
      const path = await api.projects.pickFolder();
      if (!path) return;
      const result = await api.projects.create({ workspaceRoot: path });
      const projectId = result.project.id;
      if (result.created) await api.projects.newChat(projectId);
      else await api.projects.open(projectId);
      sidebar.expandProject(projectId);
      sidebar.revealProject(projectId);
      if (sidebar.isNarrow) sidebar.closeOverlay();
    });
  }

  function deleteProject(id, chatCount) {
    return run(async () => {
      const wasCurrentProject = state.currentProjectId === id;
      const removedChatIds = [
        ...(state.history ?? []).filter((chatRecord) => chatRecord.projectId === id).map((chatRecord) => chatRecord.id),
        ...(state.drafts ?? []).filter((draft) => draft.projectId === id).map((draft) => draft.id),
      ];
      await api.projects.remove({ id, force: chatCount > 0 });
      for (const chatId of removedChatIds) drafts.current.delete(chatId);
      sidebar.forgetProject(id);
      const next = await api.snapshot();
      if (wasCurrentProject) sidebar.revealProject(next.currentProjectId);
    });
  }

  function renameChat(id, title) {
    return run(() => api.rename(id, title));
  }

  function removeChat(id) {
    return run(async () => {
      const wasCurrent = state.current?.id === id;
      await api.remove(id);
      drafts.current.delete(id);
      const next = await api.snapshot();
      if (wasCurrent) sidebar.revealProject(next.currentProjectId);
    });
  }

  function jumpToTurn(index) {
    const area = scroll.current;
    const target = area?.querySelectorAll('[data-turn]')[index];
    if (!target) return;
    const atEnd = index === current.turns.length - 1;
    atBottom.current = atEnd;
    scrollingToEnd.current = false;
    if (atEnd) hideScrollToEndPill();
    else scheduleScrollToEndPill();
    setCurrentTurn(index);
    area.scrollTop += target.getBoundingClientRect().top - area.getBoundingClientRect().top - 18;
    target.focus({ preventScroll: true });
  }

  function scrollToEnd() {
    const area = scroll.current;
    if (!area) return;
    atBottom.current = true;
    hideScrollToEndPill();
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      area.scrollTop = area.scrollHeight;
      pinnedTop.current = area.scrollTop;
      return;
    }
    scrollingToEnd.current = true;
    area.scrollTo({ top: area.scrollHeight, behavior: 'smooth' });
  }

  return (
    <div
      className={'shell' + (!current?.turns.length ? ' shell-empty' : '')}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'b') {
          if (event.repeat) return;
          event.preventDefault();
          sidebar.toggleSidebar();
          return;
        }
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key === '/') {
          if (event.repeat) return;
          event.preventDefault();
          setPickerOpen(false);
          setMenuOpen(false);
          setCommandQuery('/');
          setCommandActive(busy ? 2 : 0);
          return;
        }
        if (event.key === 'Escape') {
          if (sidebar.isNarrow && sidebar.overlayOpen) {
            sidebar.closeOverlay();
            return;
          }
          if (menuOpen) {
            setMenuOpen(false);
            menuButton.current?.querySelector('button')?.focus();
          }
        }
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'n') {
          event.preventDefault();
          if (!event.repeat) void run(() => startNewChat(state.currentProjectId));
        }
      }}
    >
      <TitleBar
        sidebarVisible={sidebar.visible}
        onToggleSidebar={sidebar.toggleSidebar}
        menuOpen={menuOpen}
        menuRef={menuButton}
        onToggleMenu={() => setMenuOpen(!menuOpen)}
        backgroundCompaction={state.backgroundCompaction}
        followUpBehavior={state.followUpBehavior ?? 'steer'}
        onToggleBackgroundCompaction={() =>
          void run(() => api.backgroundCompaction(!state.backgroundCompaction.enabled))
        }
        onToggleFollowUps={() =>
          void run(() => api.setFollowUpBehavior((state.followUpBehavior ?? 'steer') === 'steer' ? 'queue' : 'steer'))
        }
        onMinimize={() => void api.window('minimize')}
        onMaximize={() => void api.window('maximize')}
        onClose={() => void api.window('close')}
      />

      <div className="workspace">
        {sidebar.visible && (
          <ProjectSidebar
            sidebarProjects={sidebarModel.projects}
            allProjects={state.projects ?? []}
            currentProjectId={state.currentProjectId}
            scopeProjectIds={sidebarModel.scopeProjectIds}
            busy={false}
            width={sidebar.sidebarWidth}
            isNarrow={sidebar.isNarrow}
            overlayOpen={sidebar.overlayOpen}
            draftPreviews={{
              currentId: viewingAgent ? null : (thread?.id ?? null),
              currentDraft: viewingAgent ? undefined : { text, attachments },
              cachedDrafts: drafts.current,
            }}
            onSetWidth={sidebar.setSidebarWidth}
            onResetWidth={sidebar.resetSidebarWidth}
            onCloseOverlay={sidebar.closeOverlay}
            onToggleProject={sidebar.toggleProjectCollapsed}
            onNewChat={startSidebarNewChat}
            onOpenChat={openSidebarChat}
            onAddProject={addProject}
            onDeleteProject={deleteProject}
            onRenameChat={renameChat}
            onRemoveChat={removeChat}
            onSetScope={sidebar.setScopeProjectIds}
            onToggleScope={sidebar.toggleScopeProject}
          />
        )}
        <div className="chat-pane">
          {viewingAgent && activeAgent && (
            <AgentBar
              threadTitle={thread?.title ?? 'Thread'}
              agentTitle={activeAgent.title}
              onBack={() => void run(() => api.agents.select(null))}
            />
          )}
          <main className="main" style={{ '--composer-space': `${composerSpace}px` }}>
            <div
              ref={scroll}
              className="scroll"
              onWheel={() => {
                scrollingToEnd.current = false;
              }}
              onTouchStart={() => {
                scrollingToEnd.current = false;
              }}
              onScroll={() => {
                const area = scroll.current;
                if (!area) return;
                const position = area.scrollTop;
                const atEnd = area.scrollHeight - position - area.clientHeight < 30;
                if (scrollingToEnd.current) {
                  if (atEnd) {
                    scrollingToEnd.current = false;
                    atBottom.current = true;
                    pinnedTop.current = position;
                  }
                } else if (atEnd) {
                  atBottom.current = true;
                  hideScrollToEndPill();
                } else if (Math.abs(position - pinnedTop.current) > 1) {
                  if (atBottom.current) {
                    atBottom.current = false;
                    scheduleScrollToEndPill();
                  }
                } else if (atBottom.current) {
                  pinToBottom();
                }
                const top = area.getBoundingClientRect().top + 20;
                const turns = [...area.querySelectorAll('[data-turn]')];
                const firstVisible = turns.findIndex((turn) => turn.getBoundingClientRect().bottom > top);
                setCurrentTurn(atEnd ? turns.length - 1 : Math.max(0, firstVisible));
              }}
            >
              {current?.turns.length > 0 && (
                <section className="thread" aria-label="Conversation">
                  {current.turns.map((turn) => (
                    <TurnView
                      key={turn.id}
                      turn={turn}
                      onReply={(input) => void run(() => api.reply(input))}
                      onError={setLocalError}
                    />
                  ))}
                  <div aria-hidden="true" style={{ height: composerSpace }} />
                </section>
              )}
            </div>
            {showScrollToEnd && current?.turns.length > 0 && (
              <div className="scroll-to-end-wrap" style={{ bottom: composerSpace + 6 }}>
                <button
                  type="button"
                  className="scroll-to-end"
                  data-scroll-to-end="true"
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={scrollToEnd}
                >
                  <ChevronDown size={14} aria-hidden="true" />
                  <span>Scroll to end</span>
                  {(current.queue?.length ?? 0) > 0 && (
                    <span className="scroll-to-end-summary">· {current.queue.length} queued</span>
                  )}
                </button>
              </div>
            )}
            {current?.turns.length > 1 && (
              <TimelineMinimap key={current.id} turns={current.turns} current={currentTurn} onJump={jumpToTurn} />
            )}
          </main>

          <footer className="footer" ref={footer}>
            <div className="composer-region">
              {!current?.turns.length && <h1 className="composer-heading">What should Golem do?</h1>}
              {error && (
                <div className="notice" role="alert">
                  <CircleAlert size={15} />
                  <span>{error}</span>
                  {state.connection === 'offline' && (
                    <button className="notice-action" type="button" onClick={() => void run(() => api.refresh())}>
                      Retry
                    </button>
                  )}
                  {state.storageRecoverable && (
                    <button
                      className="notice-action"
                      type="button"
                      onClick={() => void run(() => api.recoverStorage())}
                      title="The unreadable file is kept as a backup"
                    >
                      Start fresh
                    </button>
                  )}
                  {localError && (
                    <IconButton label="Dismiss notice" onClick={() => setLocalError('')}>
                      <X size={14} />
                    </IconButton>
                  )}
                </div>
              )}
              {!error && state.connection === 'ready' && !state.models.length && (
                <div className="notice" role="status">
                  <CircleAlert size={15} />
                  <span>
                    No models available. Run <code>opencode</code> and use <code>/connect</code> to connect a provider.
                  </span>
                  <button className="notice-action" type="button" onClick={() => void run(() => api.refresh())}>
                    Refresh
                  </button>
                </div>
              )}
              <QueuedMessages
                queue={current?.queue ?? []}
                queueHeld={Boolean(current?.queueHeld)}
                busy={busy}
                canSteer={Boolean(state.canSteer)}
                editingId={editingQueuedId}
                onSendNow={(id) => void run(() => api.sendQueuedNow(id))}
                onEdit={startQueuedEdit}
                onRemove={(id) => void run(() => api.removeQueued(id))}
                onReorder={(id, beforeId) => void run(() => api.reorderQueued(id, beforeId))}
                onCancelEdit={cancelQueuedEdit}
              />
              {editingQueuedId && (
                <div className="queue-edit-status">
                  <Pencil size={12} aria-hidden="true" />
                  <span>Editing queued message</span>
                  <button type="button" className="notice-action" onClick={cancelQueuedEdit}>
                    Cancel
                  </button>
                </div>
              )}
              {!error && compaction && compactionMessage && (
                <div className="compaction-widget" role="status">
                  {compaction.status === 'running' ? (
                    <BrailleSpinner />
                  ) : compaction.status === 'failed' ? (
                    <CircleAlert size={13} />
                  ) : (
                    <Square size={10} fill="currentColor" />
                  )}
                  <span className={compaction.status === 'running' ? 'shimmer-text' : undefined}>
                    {compactionMessage}
                  </span>
                </div>
              )}
              <form
                ref={composer}
                className={'composer' + (dragging ? ' dragging' : '')}
                onSubmit={(event) => {
                  event.preventDefault();
                  void send();
                }}
                onDragEnter={(event) => {
                  if (!event.dataTransfer.types.includes('Files')) return;
                  event.preventDefault();
                  dragDepth.current++;
                  setDragging(true);
                }}
                onDragOver={(event) => {
                  if (event.dataTransfer.types.includes('Files')) event.preventDefault();
                }}
                onDragLeave={() => {
                  dragDepth.current = Math.max(0, dragDepth.current - 1);
                  if (!dragDepth.current) setDragging(false);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  dragDepth.current = 0;
                  setDragging(false);
                  importFiles([...event.dataTransfer.files]);
                }}
              >
                {attachments.length > 0 && (
                  <div className="attachment-list">
                    {attachments.map((file) => (
                      <span className="attachment" key={file.id}>
                        <FileText size={14} />
                        <span title={file.name}>{file.name}</span>
                        <IconButton
                          label={'Remove ' + file.name}
                          disabled={sending}
                          onClick={() =>
                            draft(
                              text,
                              attachments.filter((entry) => entry !== file),
                              editingQueuedId === null,
                            )
                          }
                        >
                          <X size={13} />
                        </IconButton>
                      </span>
                    ))}
                  </div>
                )}
                <textarea
                  ref={editor}
                  rows={2}
                  maxLength={64000}
                  spellCheck={false}
                  aria-label="Message"
                  aria-controls={showCommands && !commandPalette ? 'slash-command-options' : undefined}
                  aria-activedescendant={
                    showCommands && !commandPalette ? 'slash-command-' + commandMatches[commandIndex].id : undefined
                  }
                  value={text}
                  placeholder={dragging ? 'Drop files to attach' : 'Ask anything. @ files, $ skills, / commands'}
                  onChange={(event) => {
                    setCommandActive(0);
                    setCommandDismissed(false);
                    draft(event.target.value, attachments, editingQueuedId === null);
                  }}
                  onPaste={(event) => {
                    const files = [...event.clipboardData.files];
                    if (!files.length) return;
                    event.preventDefault();
                    importFiles(files);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && editingQueuedId) {
                      event.preventDefault();
                      event.stopPropagation();
                      cancelQueuedEdit();
                      return;
                    }
                    if (showCommands && !commandPalette && commandKeys(event, false)) return;
                    if (
                      event.key === 'Enter' &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing &&
                      event.keyCode !== 229
                    ) {
                      event.preventDefault();
                      void send(event.ctrlKey || event.metaKey);
                    }
                  }}
                />
                <div className="composer-toolbar">
                  <IconButton
                    label="Attach files"
                    disabled={!current}
                    onClick={() => void addFiles((limit) => api.pickFiles(limit), 0)}
                  >
                    <Paperclip size={17} />
                  </IconButton>
                  <div className="toolbar-spacer"></div>
                  <ModelPicker
                    models={state.models}
                    selected={selected}
                    variant={variant}
                    permission={current?.permission}
                    permissions={state.permissions}
                    open={pickerOpen}
                    onOpenChange={setPickerOpen}
                    disabled={busy || !state.models.length || editingQueuedId !== null}
                    onPick={(model, effort) =>
                      void run(() => api.pick({ providerID: model.providerID, id: model.id, variant: effort }))
                    }
                    onPermission={(level) => void run(() => api.permission(level))}
                  />
                  {editingQueuedId ? (
                    <>
                      <button
                        type="submit"
                        className="send-button"
                        aria-label="Update queued message"
                        title="Update queued message"
                        disabled={sending || !hasContent}
                      >
                        <Check size={17} strokeWidth={2.4} />
                      </button>
                      {busy && (
                        <IconButton
                          label="Stop generation"
                          className="stop-button"
                          disabled={stopping}
                          onClick={() => void stop()}
                        >
                          <Square size={13} fill="currentColor" />
                        </IconButton>
                      )}
                    </>
                  ) : busy ? (
                    <>
                      {hasContent && (
                        <button
                          type="submit"
                          className="send-button"
                          aria-label={actionLabel}
                          title={actionTitle}
                          disabled={sendDisabled}
                          onClick={(event) => {
                            if ((event.ctrlKey || event.metaKey) && running && state.canSteer) {
                              event.preventDefault();
                              void send(true);
                            }
                          }}
                        >
                          {primaryAction === 'steer' ? (
                            <CornerUpRight size={18} strokeWidth={2.2} />
                          ) : primaryAction === 'queue' ? (
                            <ListPlus size={18} strokeWidth={2.2} />
                          ) : (
                            <ArrowUp size={19} strokeWidth={2.3} />
                          )}
                        </button>
                      )}
                      <IconButton
                        label="Stop generation"
                        className={hasContent ? 'stop-button' : 'send-button'}
                        disabled={stopping}
                        onClick={() => void stop()}
                      >
                        <Square size={13} fill="currentColor" />
                      </IconButton>
                    </>
                  ) : (
                    <button
                      type="submit"
                      className="send-button"
                      aria-label="Send message"
                      title="Send message"
                      disabled={sendDisabled}
                    >
                      <ArrowUp size={19} strokeWidth={2.3} />
                    </button>
                  )}
                </div>
              </form>
              {showCommands && (
                <SlashCommandMenu
                  anchor={composer}
                  palette={commandPalette}
                  value={commandQuery ?? ''}
                  commands={commandMatches.map((command) => ({
                    ...command,
                    unavailable: commandUnavailable(command.id),
                  }))}
                  active={commandIndex}
                  onChange={(value) => {
                    setCommandQuery(value);
                    setCommandActive(0);
                  }}
                  onKeyDown={(event) => commandKeys(event, true)}
                  onDismiss={() => dismissCommands()}
                  onSelect={(id) => void executeCommand(id, commandPalette)}
                />
              )}
            </div>
          </footer>
          <AgentsCard
            agents={state.agents ?? []}
            selectedAgentId={state.selectedAgentId ?? null}
            onSelect={(id) => void run(() => api.agents.select(id))}
            onStop={(id) => void run(() => api.agents.stop(id))}
            onRemove={(id) => void run(() => api.agents.remove(id))}
          />
        </div>
      </div>
    </div>
  );
}
