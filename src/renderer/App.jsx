import { defaultBrowserState } from '../shared/browser.js';
import { BrowserPanel } from './components/BrowserPanel.jsx';
import { GolemLogo } from './components/GolemLogo.jsx';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  Bot,
  Check,
  ChevronDown,
  CircleAlert,
  CornerUpRight,
  ListPlus,
  LoaderCircle,
  Paperclip,
  Pencil,
  Square,
  X,
} from 'lucide-react';
import { AgentBar } from './components/AgentBar.jsx';
import { ComposerAttachments } from './components/Attachments.jsx';
import { BrailleSpinner } from './components/BrailleSpinner.jsx';
import { ComposerDictationPill, ComposerVoice, VoiceNotice } from './components/ComposerVoice.jsx';
import { EditorPane } from './components/editor/EditorPane.jsx';
import { IconButton } from './components/IconButton.jsx';
import { ModelPicker, modelKey } from './components/ModelPicker.jsx';
import { ProjectSidebar } from './components/sidebar/ProjectSidebar.jsx';
import { AboutSettings } from './components/settings/AboutSettings.jsx';
import { GeneralSettings } from './components/settings/GeneralSettings.jsx';
import { SettingsDialog } from './components/settings/SettingsDialog.jsx';
import { UsageDialog } from './components/UsageDialog.jsx';
import { WorkspaceChangesDialog } from './components/WorkspaceChangesDialog.jsx';
import { VoiceSettings } from './components/settings/VoiceSettings.jsx';
import { QueuedMessages } from './components/QueuedMessages.jsx';
import { QuestionPanel } from './components/QuestionPanel.jsx';
import { RightPanel } from './components/RightPanel.jsx';
import { SlashCommandMenu } from './components/SlashCommandMenu.jsx';
import { TimelineMinimap } from './components/TimelineMinimap.jsx';
import { TitleBar } from './components/TitleBar.jsx';
import { WorkspaceView } from './components/WorkspaceView.jsx';
import { TurnView } from './components/TurnView.jsx';
import { useEditorOpenState } from './hooks/useEditorOpenState.js';
import { useGridState } from './hooks/useGridState.js';
import { useRightPanelState } from './hooks/useRightPanelState.js';
import { useSidebarState } from './hooks/useSidebarState.js';
import { useVoiceInput } from './hooks/useVoiceInput.js';
import { browserPanelVisible } from './lib/browserPanel.js';
import { composerSubmitRoute, resolveComposerDispatch } from './lib/composerDispatch.js';
import { formatDirectory } from './lib/format.js';
import { insertDictation } from './lib/dictation.js';
import { dictationSubmitCopy, dictationSubmitMode } from './lib/voiceUi.js';
import {
  buildQuestionAnswers,
  deriveQuestionProgress,
  pendingFormItems,
  questionDraftKey,
  setQuestionCustomAnswer,
  toggleQuestionOption,
} from './lib/pendingUserInput.js';
import { buildProjectSidebar } from './lib/projectSidebar.js';
import { matchSlashCommands, parseSlashCommand, parseSpawnCommand } from './lib/slashCommands.js';
import { orderWorkspaceThreads } from './lib/workspaceThreads.js';
import { workspaceQuickSendInput } from './lib/workspaceQuickChat.js';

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
    agentPoke: { enabled: true, autoStart: true },
  });
  const sidebar = useSidebarState();
  const { rightPanelOpen, setRightPanelOpen } = useRightPanelState(state.current?.id ?? null);
  const grid = useGridState();
  const { editorOpen: editorOpenPreference, setEditorOpen } = useEditorOpenState();
  const editorOpen = editorOpenPreference && !grid.gridMode;
  const browserState = state.workspace?.browser ?? defaultBrowserState();
  const browserOpen = Boolean(browserState.open);
  const browserVisible = browserPanelVisible({ browserOpen, editorOpen });
  const threadDetailsVisible = Boolean(rightPanelOpen && !browserOpen);
  const sidebarRevealProject = sidebar.revealProject;
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState([]);
  const [spawnMode, setSpawnMode] = useState(false);
  const [localError, setLocalError] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState('general');
  const [usageOpen, setUsageOpen] = useState(false);
  const [changesThread, setChangesThread] = useState(null);
  const [editorRequest, setEditorRequest] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [currentTurn, setCurrentTurn] = useState(-1);
  const [showScrollToEnd, setShowScrollToEnd] = useState(false);
  const [sending, setSending] = useState(false);
  const [answering, setAnswering] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [handoffAgentId, setHandoffAgentId] = useState(null);
  const [editingQueuedId, setEditingQueuedId] = useState(null);
  const [questionDrafts, setQuestionDrafts] = useState({});
  const questionDraftsRef = useRef({});
  const answeringRef = useRef(false);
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
  const settingsButton = useRef(null);
  const usageButton = useRef(null);
  const workspaceVoiceInsertRef = useRef(null);
  const sendRef = useRef(null);
  const editorRequestId = useRef(0);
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
  const searchChats = useCallback((query, projectIds) => api.searchChats({ query, projectIds }), []);
  const voice = useVoiceInput({
    onTranscript: (transcript) => {
      if (grid.gridMode && workspaceVoiceInsertRef.current) {
        const result = workspaceVoiceInsertRef.current(transcript);
        if (result?.inserted) return result;
      }
      const area = editor.current;
      if (questionActive) {
        const context = currentQuestionContext();
        const question = context?.progress.activeQuestion;
        if (!context || !question || question.allowCustomAnswer === false) return { inserted: false };
        const value = area?.value ?? context.progress.customAnswer ?? '';
        const start = area?.selectionStart ?? value.length;
        const end = area?.selectionEnd ?? value.length;
        const result = insertDictation({ text: value, selection: { start, end } }, transcript);
        if (!result.inserted) return { inserted: false };
        const next = setQuestionCustomAnswer(question, context.answers[question.id], result.text);
        writeQuestionDraft(context.key, {
          answers: { ...context.answers, [question.id]: next },
          questionIndex: context.progress.questionIndex,
        });
        requestAnimationFrame(() => {
          const target = editor.current;
          if (!target || settingsOpen) return;
          target.focus();
          target.setSelectionRange(result.selection.start, result.selection.end);
        });
        return { inserted: true, question: true, target: `question:${context.key}:${question.id}` };
      }
      const value = area?.value ?? text;
      const start = area?.selectionStart ?? value.length;
      const end = area?.selectionEnd ?? value.length;
      const result = insertDictation({ text: value, selection: { start, end } }, transcript);
      if (!result.inserted) return { inserted: false };
      setCommandActive(0);
      setCommandDismissed(false);
      draft(result.text, attachments, editingQueuedId === null);
      requestAnimationFrame(() => {
        const next = editor.current;
        if (!next || settingsOpen) return;
        next.focus();
        next.setSelectionRange(result.selection.start, result.selection.end);
      });
      return {
        inserted: true,
        text: result.text,
        attachments,
        target: editingQueuedId !== null ? `queued:${editingQueuedId}` : 'draft',
      };
    },
  });
  const dictationSendMode = dictationSubmitMode({ phase: voice.phase, pendingSend: voice.sendPending });
  const registerWorkspaceVoice = useCallback((insert) => {
    workspaceVoiceInsertRef.current = insert;
  }, []);
  const dictationShortcut = modLabel === '⌘' ? '⌘⇧D' : 'Ctrl+Shift+D';
  const thread = state.current;
  const activeAgent = state.activeAgent ?? null;
  const viewingAgent = Boolean(activeAgent);
  const current = activeAgent ?? thread;
  const hasTurns = Boolean(current?.turns.length);
  const pendingForm = pendingFormItems(current?.turns ?? [])[0] ?? null;
  const pendingQuestionKey = pendingForm && current ? questionDraftKey(current.id, pendingForm.id) : null;
  const questionDraft = pendingQuestionKey ? (questionDrafts[pendingQuestionKey] ?? null) : null;
  const questionAnswers = questionDraft?.answers ?? {};
  const questionProgress = pendingForm
    ? deriveQuestionProgress(pendingForm.questions, questionAnswers, questionDraft?.questionIndex ?? 0)
    : null;
  const activeQuestion = questionProgress?.activeQuestion ?? null;
  const questionActive = Boolean(activeQuestion);
  const spawnDisabled = viewingAgent || editingQueuedId !== null || sending || voice.sendPending;
  const spawnActive = spawnMode && !viewingAgent && editingQueuedId === null && !questionActive;
  const dictationCopy = dictationSubmitCopy({ mode: dictationSendMode, phase: voice.phase, spawnMode: spawnActive });
  const questionResponding = answering || Boolean(pendingForm?.replying);
  const questionChoiceOnly = Boolean(questionActive && activeQuestion.allowCustomAnswer === false);
  const displayedText = questionActive ? (questionProgress.customAnswer ?? '') : text;
  const composerPlaceholder = questionActive
    ? questionChoiceOnly
      ? 'Choose an option above'
      : activeQuestion.options.length === 0
        ? 'Type your answer'
        : 'Type your own answer, or leave this blank to use the selected option'
    : dragging
      ? 'Drop files to attach'
      : spawnActive
        ? 'Tell an agent what to do'
        : 'Ask anything. @ files, $ skills, / commands';
  const questionActionLabel = !questionActive
    ? ''
    : questionResponding
      ? 'Submitting...'
      : dictationSendMode === 'pending'
        ? 'Sending…'
        : questionProgress.isLastQuestion
          ? questionProgress.questionIndex > 0
            ? 'Submit answers'
            : 'Submit answer'
          : 'Next question';
  const questionDisabled =
    !questionActive ||
    questionResponding ||
    dictationSendMode === 'blocked' ||
    dictationSendMode === 'pending' ||
    (dictationSendMode !== 'queue' &&
      (questionProgress.isLastQuestion ? !questionProgress.isComplete : !questionProgress.canAdvance));
  const sidebarModel = useMemo(
    () =>
      buildProjectSidebar({
        projects: state.projects ?? [],
        history: state.history ?? [],
        drafts: state.drafts ?? [],
        scopeProjectIds: sidebar.scopeProjectIds,
        collapsedProjectIds: sidebar.collapsedProjectIds,
        currentId: thread?.id ?? null,
        projectOrder: sidebar.projectOrder,
        chatOrder: sidebar.chatOrder,
      }),
    [
      state.projects,
      state.history,
      state.drafts,
      sidebar.scopeProjectIds,
      sidebar.collapsedProjectIds,
      sidebar.projectOrder,
      sidebar.chatOrder,
      thread?.id,
    ],
  );
  const workspaceGroup = sidebarModel.projects.find((entry) => entry.project.id === state.currentProjectId);
  const workspaceOrder = workspaceGroup
    ? [...workspaceGroup.chats.map((chat) => chat.id), ...(workspaceGroup.draft ? [workspaceGroup.draft.id] : [])]
    : [];
  const workspaceThreads = orderWorkspaceThreads(state.workspace?.threads ?? [], workspaceOrder);
  const workspaceProject = (state.projects ?? []).find((project) => project.id === state.currentProjectId);
  const workspaceRoot = workspaceProject?.workspaceRoot ?? current?.directory ?? '';
  const workspaceName = workspaceProject?.title?.trim() || (workspaceRoot ? formatDirectory(workspaceRoot) : '');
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
      failed: 'The provider could not compact this session.',
    }[compaction?.status];
  const commandPalette = commandQuery !== null;
  const commandMatches = matchSlashCommands(commandPalette ? commandQuery : text);
  const showCommands =
    !questionActive &&
    !pickerOpen &&
    editingQueuedId === null &&
    (commandPalette || (!commandDismissed && commandMatches.length > 0));
  const commandIndex = Math.min(commandActive, Math.max(0, commandMatches.length - 1));
  const spawnCommand = parseSpawnCommand(text);
  const inlineCommand = spawnCommand ? 'spawn' : parseSlashCommand(text);
  const running = Boolean(state.busy);
  const primaryAction = resolveComposerDispatch({
    running,
    canSteer: Boolean(state.canSteer),
    followUpBehavior: state.followUpBehavior ?? 'steer',
    spawnMode: spawnActive,
  });
  const actionLabel =
    primaryAction === 'spawn'
      ? 'Spawn agent'
      : primaryAction === 'steer'
        ? 'Steer message'
        : primaryAction === 'queue'
          ? 'Queue message'
          : 'Send message';
  const actionTitle =
    primaryAction === 'spawn'
      ? 'Spawn agent'
      : primaryAction === 'steer'
        ? `Steer message · ${modLabel}+Enter to queue`
        : primaryAction === 'queue'
          ? running && state.canSteer
            ? `Queue message · ${modLabel}+Enter to steer`
            : 'Queue message'
          : 'Send message';
  const hasContent = Boolean(text.trim() || attachments.length);
  const voiceSendVisible = dictationSendMode === 'queue' || dictationSendMode === 'pending';
  const sendDisabled =
    sending ||
    dictationSendMode === 'blocked' ||
    dictationSendMode === 'pending' ||
    (!selected && !inlineCommand) ||
    (!hasContent && dictationSendMode !== 'queue');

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
    if (revealedInitial.current || !state.currentProjectId || !(state.projects?.length > 0)) return;
    revealedInitial.current = true;
    sidebarRevealProject(state.currentProjectId);
  }, [state.currentProjectId, state.projects, sidebarRevealProject]);

  useEffect(() => {
    if (grid.gridMode && editorOpenPreference) setEditorOpen(false);
  }, [grid.gridMode, editorOpenPreference, setEditorOpen]);

  useEffect(() => {
    if (!current || current.id === lastChat.current) return;
    voice.cancel();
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
    setCommandQuery(null);
    setCommandDismissed(false);
    setCommandActive(0);
    setSpawnMode(false);
    atBottom.current = true;
    scrollingToEnd.current = false;
    hideScrollToEndPill();
    setCurrentTurn(-1);
    if (!editorOpen) editor.current?.focus();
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
  }, [displayedText]);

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
    setSpawnMode(false);
    const files = (item.attachments ?? []).map((file) => ({ ...file, id: crypto.randomUUID() }));
    draft(item.text ?? '', files, false);
    requestAnimationFrame(() => editor.current?.focus());
  }

  function cancelQueuedEdit() {
    if (editingQueuedId === null || voice.sendPending) return;
    const previous = queuedEditDraft.current;
    queuedEditDraft.current = null;
    setEditingQueuedId(null);
    draft(previous?.text ?? '', previous?.attachments ?? []);
    void api.cancelQueuedEdit().catch((error) => setLocalError(error.message));
    requestAnimationFrame(() => editor.current?.focus());
  }

  async function saveQueuedEdit(snapshot = { text, attachments }) {
    if (!editingQueuedId || sending) return;
    const previous = queuedEditDraft.current;
    setSending(true);
    setLocalError('');
    try {
      await api.editQueued(editingQueuedId, { text: snapshot.text, attachments: snapshot.attachments });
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
    if (pickingFiles.current || voice.sendPending) return;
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
    if (!files.length || voice.sendPending) return;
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

  function currentQuestionContext() {
    const snapshot = stateRef.current ?? state;
    const record = snapshot.activeAgent ?? snapshot.current;
    const form = pendingFormItems(record?.turns ?? [])[0] ?? null;
    if (!form) return null;
    const key = questionDraftKey(record.id, form.id);
    const stored = questionDraftsRef.current[key];
    const answers = stored?.answers ?? {};
    const index = stored?.questionIndex ?? 0;
    return {
      form,
      key,
      answers,
      progress: deriveQuestionProgress(form.questions, answers, index),
    };
  }

  function writeQuestionDraft(key, entry) {
    const next = { ...questionDraftsRef.current, [key]: entry };
    questionDraftsRef.current = next;
    setQuestionDrafts(next);
  }

  function removeQuestionDraft(key) {
    const next = { ...questionDraftsRef.current };
    delete next[key];
    questionDraftsRef.current = next;
    setQuestionDrafts(next);
  }

  function goToQuestion(index) {
    const context = currentQuestionContext();
    if (!context || answeringRef.current) return;
    const nextIndex = Math.max(0, Math.min(index, context.form.questions.length - 1));
    writeQuestionDraft(context.key, { answers: context.answers, questionIndex: nextIndex });
  }

  function selectQuestionOption(questionId, optionValue) {
    const context = currentQuestionContext();
    const question = context?.progress.activeQuestion;
    if (!context || !question || question.id !== questionId || answeringRef.current) return false;
    const next = toggleQuestionOption(question, context.answers[questionId], optionValue);
    writeQuestionDraft(context.key, {
      answers: { ...context.answers, [questionId]: next },
      questionIndex: context.progress.questionIndex,
    });
    return true;
  }

  function changeQuestionAnswer(value) {
    const context = currentQuestionContext();
    const question = context?.progress.activeQuestion;
    if (!context || !question || question.allowCustomAnswer === false || answeringRef.current) return;
    const next = setQuestionCustomAnswer(question, context.answers[question.id], value);
    writeQuestionDraft(context.key, {
      answers: { ...context.answers, [question.id]: next },
      questionIndex: context.progress.questionIndex,
    });
  }

  function previousQuestion() {
    const context = currentQuestionContext();
    if (!context || answeringRef.current || voice.sendPending || context.progress.questionIndex <= 0) return;
    goToQuestion(context.progress.questionIndex - 1);
  }

  function advanceQuestion() {
    const context = currentQuestionContext();
    if (!context || !context.progress.activeQuestion || answeringRef.current) return;
    if (context.progress.isLastQuestion) {
      const answers = buildQuestionAnswers(context.form.questions, context.answers);
      if (answers) void submitQuestionReply(context.key, context.form.id, answers);
      return;
    }
    if (context.progress.canAdvance) goToQuestion(context.progress.questionIndex + 1);
  }

  function dismissQuestion() {
    const context = currentQuestionContext();
    if (!context || answeringRef.current) return;
    void submitQuestionReply(context.key, context.form.id, null);
  }

  async function submitQuestionReply(key, formId, answer) {
    if (answeringRef.current) return;
    answeringRef.current = true;
    setAnswering(true);
    setLocalError('');
    try {
      await api.reply({ id: formId, answer });
      removeQuestionDraft(key);
    } catch (error) {
      setLocalError(error.message);
    } finally {
      answeringRef.current = false;
      setAnswering(false);
    }
  }

  async function submitSpawn(query, { attachments: files = [], draftId: targetDraftId } = {}) {
    if (viewingAgent) {
      setLocalError('Spawn new agents from the main thread.');
      return false;
    }
    if (!selected) {
      setLocalError('Choose an available model.');
      return false;
    }
    const draftId = targetDraftId ?? current?.id;
    setSending(true);
    let spawned = false;
    await run(async () => {
      await api.agents.spawn({
        query: query ?? '',
        model: { id: selected.id, providerID: selected.providerID, instanceId: selected.instanceId, variant },
        attachments: files,
      });
      setRightPanelOpen(true);
      if (browserOpen) await api.workspace.updateBrowser({ open: false });
      if (draftId) drafts.current.delete(draftId);
      const activeId = stateRef.current ? snapshotActiveId(stateRef.current) : current?.id;
      if (activeId === draftId) {
        setText('');
        setAttachments([]);
      }
      dismissCommands(true);
      spawned = true;
    });
    setSending(false);
    return spawned;
  }

  function toggleBrowserPanel() {
    if (browserOpen) {
      void run(() => api.workspace.updateBrowser({ open: false }));
      return;
    }
    setRightPanelOpen(false);
    void run(() => api.workspace.updateBrowser({ open: true }));
  }

  function toggleThreadDetails() {
    if (threadDetailsVisible) {
      setRightPanelOpen(false);
      return;
    }
    if (browserOpen) void run(() => api.workspace.updateBrowser({ open: false }));
    if (!rightPanelOpen) setRightPanelOpen(true);
  }

  async function send(alternate = false, options = {}) {
    if (!options.afterDictation) {
      const mode = dictationSubmitMode({ phase: voice.phase, pendingSend: voice.sendPending });
      if (mode === 'pending' || mode === 'blocked') return;
      if (mode === 'queue') {
        const questionContext = questionActive ? currentQuestionContext() : null;
        const queuedTarget =
          editingQueuedId !== null
            ? `queued:${editingQueuedId}`
            : questionContext
              ? `question:${questionContext.key}:${questionContext.progress.activeQuestion?.id ?? ''}`
              : 'draft';
        voice.submitAfterDictation((result) => {
          if (result?.inserted && result.target === queuedTarget) {
            sendRef.current(alternate, { afterDictation: true, snapshot: result });
          }
        });
        return;
      }
    }
    const draftText = options.snapshot?.text ?? text;
    const draftAttachments = options.snapshot?.attachments ?? attachments;
    const route = composerSubmitRoute({
      questionActive,
      editingQueued: editingQueuedId !== null,
      inlineCommand,
      spawnMode: spawnActive,
    });
    if (route === 'question') {
      advanceQuestion();
      return;
    }
    if (route === 'queued-edit') {
      await saveQueuedEdit({ text: draftText, attachments: draftAttachments });
      return;
    }
    if (route === 'command') {
      await executeCommand(inlineCommand, false);
      return;
    }
    if (draftText.trim() === '/') {
      setCommandDismissed(false);
      return;
    }
    if (route === 'spawn') {
      if (sending || (!draftText.trim() && !draftAttachments.length)) return;
      await submitSpawn(draftText, { attachments: draftAttachments });
      return;
    }
    if (!selected || sending || (!draftText.trim() && !draftAttachments.length)) return;
    const action = resolveComposerDispatch({
      running: Boolean(state.busy),
      canSteer: Boolean(state.canSteer),
      followUpBehavior: state.followUpBehavior ?? 'steer',
      alternate,
    });
    const submitted = { text: draftText, attachments: draftAttachments };
    setSending(true);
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
        model: { id: selected.id, providerID: selected.providerID, instanceId: selected.instanceId, variant },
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

  useLayoutEffect(() => {
    sendRef.current = send;
  });

  async function stop() {
    if (stopping) return;
    setStopping(true);
    await run(() => api.stop());
    setStopping(false);
  }

  function commandUnavailable(id) {
    if (id === 'stop') return !busy ? 'No operation is running.' : stopping ? 'Stopping…' : '';
    if (id === 'spawn') return viewingAgent ? 'Spawn new agents from the main thread.' : '';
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
    if (id === 'spawn') {
      if (viewingAgent) {
        setLocalError('Spawn new agents from the main thread.');
        return;
      }
      if (palette || !spawnCommand) {
        dismissCommands();
        draft('/spawn ', attachments);
        requestAnimationFrame(() => editor.current?.focus());
        return;
      }
      if (!spawnCommand.query) {
        dismissCommands();
        draft('/spawn ', attachments);
        requestAnimationFrame(() => editor.current?.focus());
        return;
      }
      await submitSpawn(spawnCommand.query, { attachments });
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
        await api.compact({
          id: selected.id,
          providerID: selected.providerID,
          instanceId: selected.instanceId,
          variant,
        });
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
    grid.setGridMode(false);
    setEditorOpen(false);
    setSpawnMode(false);
    return next.current?.id ?? null;
  }

  function startSidebarNewChat(projectId) {
    if (!projectId) return;
    void run(() => startNewChat(projectId));
  }

  function openSidebarChat(chatId, projectId) {
    sidebar.revealProject(projectId);
    if (sidebar.isNarrow) sidebar.closeOverlay();
    setEditorOpen(false);
    void run(async () => {
      await api.open(chatId);
      grid.setGridMode(false);
      requestAnimationFrame(() => editor.current?.focus());
    });
  }

  function toggleWorkspace() {
    const next = !grid.gridMode;
    voice.cancel();
    if (next) {
      setEditorOpen(false);
      if (state.selectedAgentId) void run(() => api.agents.select(null));
      setPickerOpen(false);
    }
    grid.setGridMode(next);
  }

  function toggleWorkspaceForProject(projectId) {
    if (grid.gridMode && state.currentProjectId === projectId) {
      grid.setGridMode(false);
      return;
    }
    void run(async () => {
      if (state.currentProjectId !== projectId) await api.projects.open(projectId);
      voice.cancel();
      setEditorOpen(false);
      if (state.selectedAgentId) await api.agents.select(null);
      setPickerOpen(false);
      grid.setGridMode(true);
    });
  }

  function openInEditor(path, options = {}) {
    if (!path) return;
    voice.cancel();
    const id = ++editorRequestId.current;
    grid.setGridMode(false);
    setEditorOpen(true);
    setEditorRequest({ id, path, line: options.line ?? null });
  }

  function toggleEditor() {
    if (editorOpenPreference) {
      setEditorOpen(false);
      if (!grid.gridMode) requestAnimationFrame(() => editor.current?.focus());
      return;
    }
    voice.cancel();
    grid.setGridMode(false);
    setEditorOpen(true);
  }

  async function openWorkspaceThread(id) {
    if (state.selectedAgentId) await api.agents.select(null);
    if (state.current?.id !== id) await api.open(id);
    voice.cancel();
    grid.setGridMode(false);
    requestAnimationFrame(() => editor.current?.focus());
  }

  async function createWorkspaceThread({ text, attachments = [], model, variant: effort = '' }) {
    const clean = String(text ?? '').trim();
    if (!clean && !attachments.length) throw new Error('Describe what the thread should do.');
    if (!model) throw new Error('Choose an available model.');
    const projectId = state.currentProjectId ?? state.current?.projectId;
    if (!projectId) throw new Error('Open a project first.');
    await api.projects.newChat(projectId);
    setSpawnMode(false);
    await api.send({
      text: clean,
      attachments,
      model: {
        id: model.id,
        providerID: model.providerID,
        instanceId: model.instanceId,
        ...(effort ? { variant: effort } : {}),
      },
      mode: 'auto',
    });
  }

  async function sendWorkspaceMessage({ chatId, text, model, variant = '' }) {
    const input = workspaceQuickSendInput({ chatId, text, model, variant });
    if (!input) throw new Error('Enter a message.');
    return api.send(input);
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

  function updateThreadSummary(id) {
    return run(async () => {
      const result = await api.updateThreadSummary(id);
      if (result?.status === 'failed') {
        throw new Error(result.message || 'Could not update the thread summary.');
      }
    });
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

  function openSettings(section = 'general') {
    voice.cancel();
    setUsageOpen(false);
    setChangesThread(null);
    setSettingsSection(section);
    setSettingsOpen(true);
  }

  function openUsage() {
    voice.cancel();
    setSettingsOpen(false);
    setChangesThread(null);
    setUsageOpen(true);
  }

  function openWorkspaceChanges(threadId) {
    const target = workspaceThreads.find((thread) => thread.id === threadId);
    voice.cancel();
    setSettingsOpen(false);
    setUsageOpen(false);
    setChangesThread({ id: threadId, title: target?.title ?? 'Untitled thread' });
  }

  async function handoffAgent(id) {
    if (handoffAgentId) return;
    setHandoffAgentId(id);
    try {
      await run(() => api.agents.handoff(id));
    } finally {
      setHandoffAgentId(null);
    }
  }

  return (
    <div
      className={'shell' + (grid.gridMode ? ' shell-workspace' : !current?.turns.length ? ' shell-empty' : '')}
      onKeyDown={(event) => {
        if (event.target instanceof Element && event.target.closest('.settings-dialog, .usage-dialog, .changes-dialog'))
          return;
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
        if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'd') {
          event.preventDefault();
          if (editorOpen) return;
          if (!event.repeat && !settingsOpen) voice.toggle();
          return;
        }
        if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'g') {
          event.preventDefault();
          if (!event.repeat && !settingsOpen) toggleWorkspace();
          return;
        }
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'b') {
          if (event.repeat) return;
          event.preventDefault();
          sidebar.toggleSidebar();
          return;
        }
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key === '/') {
          if (questionActive) return;
          if (event.repeat) return;
          event.preventDefault();
          setPickerOpen(false);
          setCommandQuery('/');
          setCommandActive(busy ? 2 : 0);
          return;
        }
        if (event.key === 'Escape') {
          if (voice.phase === 'recording' || voice.phase === 'starting' || voice.sendPending) {
            event.preventDefault();
            event.stopPropagation();
            voice.cancel();
            return;
          }
          if (sidebar.isNarrow && sidebar.overlayOpen) {
            sidebar.closeOverlay();
            return;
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
        rightPanelOpen={threadDetailsVisible}
        onToggleRightPanel={toggleThreadDetails}
        browserOpen={browserOpen}
        onToggleBrowser={toggleBrowserPanel}
        editorOpen={editorOpen}
        onToggleEditor={toggleEditor}
        workspaceMode={grid.gridMode}
        onToggleWorkspace={toggleWorkspace}
        onMinimize={() => void api.window('minimize')}
        onMaximize={() => void api.window('maximize')}
        onClose={() => void api.window('close')}
      />

      {settingsOpen && (
        <SettingsDialog
          initialSection={settingsSection}
          returnFocusRef={settingsButton}
          onClose={() => setSettingsOpen(false)}
          renderSection={(section) => {
            if (section === 'general') {
              return (
                <GeneralSettings
                  backgroundCompaction={state.backgroundCompaction}
                  followUpBehavior={state.followUpBehavior ?? 'steer'}
                  agentPoke={state.agentPoke}
                  onToggleBackgroundCompaction={() =>
                    void run(() => api.backgroundCompaction(!state.backgroundCompaction.enabled))
                  }
                  onChangeFollowUpBehavior={(value) => void run(() => api.setFollowUpBehavior(value))}
                  onToggleAgentPoke={() => void run(() => api.agentPoke({ enabled: !state.agentPoke?.enabled }))}
                  onToggleAgentPokeAutoStart={() =>
                    void run(() => api.agentPoke({ autoStart: !state.agentPoke?.autoStart }))
                  }
                />
              );
            }
            if (section === 'about') return <AboutSettings />;
            if (section === 'voice') return <VoiceSettings />;
            return null;
          }}
        />
      )}

      {usageOpen && <UsageDialog onClose={() => setUsageOpen(false)} returnFocusRef={usageButton} />}
      {changesThread && (
        <WorkspaceChangesDialog
          threadId={changesThread.id}
          threadTitle={changesThread.title}
          signature={(() => {
            const live = workspaceThreads.find((thread) => thread.id === changesThread.id);
            const changes = live?.changes;
            return changes ? `${changes.files}:${changes.additions}:${changes.deletions}` : '';
          })()}
          onClose={() => setChangesThread(null)}
        />
      )}

      <div className="workspace">
        {sidebar.visible && (
          <ProjectSidebar
            sidebarProjects={sidebarModel.projects}
            allProjects={state.projects ?? []}
            allProjectIds={sidebarModel.allProjectIds}
            currentProjectId={state.currentProjectId}
            workspaceMode={grid.gridMode}
            onToggleWorkspace={toggleWorkspaceForProject}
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
            onUpdateThreadSummary={updateThreadSummary}
            onRemoveChat={removeChat}
            onSetScope={sidebar.setScopeProjectIds}
            onToggleScope={sidebar.toggleScopeProject}
            onReorderProjects={sidebar.setProjectOrder}
            onReorderChats={sidebar.setChatOrder}
            onOpenSettings={() => openSettings('general')}
            settingsButtonRef={settingsButton}
            onOpenUsage={() => openUsage()}
            usageButtonRef={usageButton}
            onSearchChats={searchChats}
            searchHistory={sidebar.searchHistory}
            onRememberSearch={sidebar.rememberSearch}
            onClearSearchHistory={sidebar.clearSearchHistory}
          />
        )}
        <div className={'chat-pane' + (grid.gridMode ? ' workspace-mode' : '') + (editorOpen ? ' editor-open' : '')}>
          {grid.gridMode && (
            <WorkspaceView
              projectTitle={workspaceProject?.title ?? 'Workspace'}
              threads={workspaceThreads}
              currentId={state.current?.id}
              models={state.models}
              defaultModel={selected}
              defaultVariant={variant}
              voice={voice}
              dictationShortcut={dictationShortcut}
              error={localError}
              onDismissError={() => setLocalError('')}
              onOpenThread={(id) => run(() => openWorkspaceThread(id))}
              onCreateThread={createWorkspaceThread}
              onSendMessage={sendWorkspaceMessage}
              onPickFiles={(limit) => api.pickFiles(limit)}
              onOpenSettings={openSettings}
              registerVoiceInsert={registerWorkspaceVoice}
              onRenameThread={(id, title) => void renameChat(id, title)}
              onRemoveThread={(id) => void removeChat(id)}
              onUpdateThreadSummary={updateThreadSummary}
              onOpenChanges={openWorkspaceChanges}
            />
          )}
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
                      onOpenFile={openInEditor}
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
              {!current?.turns.length && (
                <div className="composer-welcome">
                  <GolemLogo size={64} />
                  <h1 className="composer-heading">{workspaceName ? `New ${workspaceName} session` : 'New session'}</h1>
                </div>
              )}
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
                    No models available. Connect OpenCode with <code>opencode</code> → <code>/connect</code>, or sign in
                    to Codex with <code>codex login</code>.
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
                pendingSend={voice.sendPending}
              />
              {editingQueuedId && (
                <div className="queue-edit-status">
                  <Pencil size={12} aria-hidden="true" />
                  <span>Editing queued message</span>
                  <button
                    type="button"
                    className="notice-action"
                    disabled={voice.sendPending}
                    onClick={cancelQueuedEdit}
                  >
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
              <VoiceNotice voice={voice} onOpenSettings={openSettings} />
              {questionActive && (
                <QuestionPanel
                  request={pendingForm}
                  answers={questionAnswers}
                  questionIndex={questionProgress.questionIndex}
                  isResponding={questionResponding}
                  disabled={answering || voice.sendPending}
                  onToggleOption={selectQuestionOption}
                  onAdvance={advanceQuestion}
                  onDismiss={dismissQuestion}
                />
              )}
              <form
                ref={composer}
                className={'composer' + (dragging && !questionActive ? ' dragging' : '')}
                onSubmit={(event) => {
                  event.preventDefault();
                  void send();
                }}
                onDragEnter={(event) => {
                  if (questionActive || voice.sendPending || !event.dataTransfer.types.includes('Files')) return;
                  event.preventDefault();
                  dragDepth.current++;
                  setDragging(true);
                }}
                onDragOver={(event) => {
                  if (!questionActive && !voice.sendPending && event.dataTransfer.types.includes('Files'))
                    event.preventDefault();
                }}
                onDragLeave={() => {
                  dragDepth.current = Math.max(0, dragDepth.current - 1);
                  if (!dragDepth.current) setDragging(false);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  dragDepth.current = 0;
                  setDragging(false);
                  if (!questionActive) importFiles([...event.dataTransfer.files]);
                }}
              >
                <ComposerDictationPill voice={voice} />
                {!questionActive && attachments.length > 0 && (
                  <ComposerAttachments
                    attachments={attachments}
                    disabled={sending || voice.sendPending}
                    onRemove={(file) =>
                      draft(
                        text,
                        attachments.filter((entry) => entry !== file),
                        editingQueuedId === null,
                      )
                    }
                  />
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
                  value={displayedText}
                  placeholder={composerPlaceholder}
                  disabled={questionActive && (questionChoiceOnly || questionResponding)}
                  readOnly={voice.sendPending}
                  onChange={(event) => {
                    if (voice.sendPending) return;
                    if (questionActive) {
                      changeQuestionAnswer(event.target.value);
                      return;
                    }
                    setCommandActive(0);
                    setCommandDismissed(false);
                    draft(event.target.value, attachments, editingQueuedId === null);
                  }}
                  onPaste={(event) => {
                    if (questionActive || voice.sendPending) return;
                    const files = [...event.clipboardData.files];
                    if (!files.length) return;
                    event.preventDefault();
                    importFiles(files);
                  }}
                  onKeyDown={(event) => {
                    if (
                      event.key === 'Escape' &&
                      (voice.phase === 'recording' || voice.phase === 'starting' || voice.sendPending)
                    ) {
                      event.preventDefault();
                      event.stopPropagation();
                      voice.cancel();
                      return;
                    }
                    if (event.key === 'Escape' && editingQueuedId && !questionActive) {
                      event.preventDefault();
                      event.stopPropagation();
                      cancelQueuedEdit();
                      return;
                    }
                    if (questionActive) {
                      if (
                        event.key === 'Enter' &&
                        !event.shiftKey &&
                        !event.nativeEvent.isComposing &&
                        event.keyCode !== 229
                      ) {
                        event.preventDefault();
                        void send(false);
                      }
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
                  {!questionActive && (
                    <IconButton
                      label="Attach files"
                      disabled={!current || voice.sendPending}
                      onClick={() => void addFiles((limit) => api.pickFiles(limit), 0)}
                    >
                      <Paperclip size={17} />
                    </IconButton>
                  )}
                  {!questionActive && (
                    <ComposerVoice voice={voice} shortcutLabel={dictationShortcut} onOpenSettings={openSettings} />
                  )}
                  {!questionActive && (
                    <IconButton
                      label="Add agent"
                      title={
                        viewingAgent
                          ? 'Spawn new agents from the main thread.'
                          : editingQueuedId !== null
                            ? 'Finish editing the queued message first.'
                            : spawnActive
                              ? 'Agent mode on · click to chat normally'
                              : 'Spawn an agent from this message'
                      }
                      className={'agent-mode-toggle' + (spawnActive ? ' active' : '')}
                      aria-pressed={spawnActive}
                      disabled={spawnDisabled}
                      onClick={() => setSpawnMode((value) => !value)}
                    >
                      <Bot size={16} />
                    </IconButton>
                  )}
                  <div className="toolbar-spacer"></div>
                  <ModelPicker
                    models={state.models}
                    selected={selected}
                    variant={variant}
                    permission={current?.permission}
                    permissions={state.permissions}
                    open={pickerOpen}
                    onOpenChange={setPickerOpen}
                    disabled={
                      busy || !state.models.length || editingQueuedId !== null || questionActive || voice.sendPending
                    }
                    onPick={(model, effort) =>
                      void run(() =>
                        api.pick({
                          providerID: model.providerID,
                          id: model.id,
                          instanceId: model.instanceId,
                          variant: effort,
                        }),
                      )
                    }
                    onPermission={(level) => void run(() => api.permission(level))}
                  />
                  {questionActive ? (
                    <>
                      {questionProgress.questionIndex > 0 && (
                        <button
                          type="button"
                          className="question-previous"
                          disabled={questionResponding || voice.sendPending}
                          onClick={previousQuestion}
                        >
                          Previous
                        </button>
                      )}
                      <button
                        type="submit"
                        className="send-button question-submit"
                        aria-label={dictationCopy?.label ?? questionActionLabel}
                        title={dictationCopy?.title ?? questionActionLabel}
                        aria-busy={dictationSendMode === 'pending' || undefined}
                        disabled={questionDisabled}
                      >
                        {questionActionLabel}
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
                  ) : editingQueuedId ? (
                    <>
                      <button
                        type="submit"
                        className="send-button"
                        aria-label={dictationCopy?.label ?? 'Update queued message'}
                        title={dictationCopy?.title ?? 'Update queued message'}
                        aria-busy={dictationSendMode === 'pending' || undefined}
                        disabled={
                          sending ||
                          dictationSendMode === 'blocked' ||
                          dictationSendMode === 'pending' ||
                          (!hasContent && dictationSendMode !== 'queue')
                        }
                      >
                        {dictationSendMode === 'pending' ? (
                          <LoaderCircle size={16} className="voice-spin" />
                        ) : (
                          <Check size={17} strokeWidth={2.4} />
                        )}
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
                      {(hasContent || voiceSendVisible) && (
                        <button
                          type="submit"
                          className="send-button"
                          aria-label={dictationCopy?.label ?? actionLabel}
                          title={dictationCopy?.title ?? actionTitle}
                          aria-busy={dictationSendMode === 'pending' || undefined}
                          disabled={sendDisabled}
                          onClick={(event) => {
                            if ((event.ctrlKey || event.metaKey) && running && state.canSteer) {
                              event.preventDefault();
                              void send(true);
                            }
                          }}
                        >
                          {dictationSendMode === 'pending' ? (
                            <LoaderCircle size={16} className="voice-spin" />
                          ) : primaryAction === 'steer' ? (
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
                        className={hasContent || voiceSendVisible ? 'stop-button' : 'send-button'}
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
                      aria-label={dictationCopy?.label ?? actionLabel}
                      title={dictationCopy?.title ?? actionTitle}
                      aria-busy={dictationSendMode === 'pending' || undefined}
                      disabled={sendDisabled}
                    >
                      {dictationSendMode === 'pending' ? (
                        <LoaderCircle size={16} className="voice-spin" />
                      ) : (
                        <ArrowUp size={19} strokeWidth={2.3} />
                      )}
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
          <EditorPane
            open={editorOpen}
            projectId={state.currentProjectId}
            projectTitle={workspaceProject?.title ?? ''}
            request={editorRequest}
          />
        </div>
        <RightPanel
          open={!grid.gridMode && !editorOpen && threadDetailsVisible}
          agents={state.agents ?? []}
          selectedAgentId={state.selectedAgentId ?? null}
          handoffAgentId={handoffAgentId}
          threadId={thread?.id ?? null}
          threadTitle={thread?.title ?? ''}
          summary={thread?.summary ?? ''}
          summaryUpdated={thread?.summaryUpdated ?? null}
          summaryRegenerating={Boolean(state.summaryRegenerating)}
          summaryHasContext={Boolean(
            thread &&
            ((thread.turns?.length ?? 0) > 0 || (thread.queue?.length ?? 0) > 0 || (state.agents?.length ?? 0) > 0),
          )}
          onUpdateThreadSummary={() => {
            if (thread?.id) void updateThreadSummary(thread.id);
          }}
          onSelect={(id) => void run(() => api.agents.select(id))}
          onStop={(id) => void run(() => api.agents.stop(id))}
          onHandoff={(id) => handoffAgent(id)}
          onRemove={(id) => void run(() => api.agents.remove(id))}
        />
        <BrowserPanel
          key={state.currentProjectId ?? 'none'}
          open={browserVisible}
          projectId={state.currentProjectId}
          browser={browserState}
          onUpdate={(patch) => void run(() => api.workspace.updateBrowser(patch))}
          onNewTab={() => void run(() => api.workspace.newBrowserTab())}
          onActivateTab={(tabId) => void run(() => api.workspace.activateBrowserTab(tabId))}
          onCloseTab={(tabId) => void run(() => api.workspace.closeBrowserTab(tabId))}
          onNavigateTab={(tabId, url) => void run(() => api.workspace.navigateBrowserTab({ tabId, url }))}
          onSetTabTitle={(tabId, title) => void run(() => api.workspace.setBrowserTabTitle({ tabId, title }))}
          onOpenExternal={(url) => void run(() => api.openExternal(url))}
        />
      </div>
    </div>
  );
}
