import { useWorkflowManager } from '../hooks/useWorkflowManager.js';
import { replaceWorkflowName, workflowArgument, workflowChoices } from '../lib/workflowCommand.js';
import { workflowNameKey } from '../../shared/workflowNames.js';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { findPane } from '../../shared/workspaceLayout.js';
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
import { ComposerAttachments } from './Attachments.jsx';
import { BrailleSpinner } from './icons/BrailleSpinner.jsx';
import { ComposerDictationPill, ComposerVoice, VoiceNotice } from './ComposerVoice.jsx';
import { ThreadSplashLogo } from './icons/ThreadSplashLogo.jsx';
import { IconButton } from './IconButton.jsx';
import { selectionInstanceId } from '../../engine/providers/contracts.mjs';
import { resolveNewThreadModel } from '../lib/newThreadModel.js';
import { ModelPicker } from './ModelPicker.jsx';
import { QueuedMessages } from './QueuedMessages.jsx';
import { QuestionPanel } from './QuestionPanel.jsx';
import { SlashCommandMenu } from './SlashCommandMenu.jsx';
import { TimelineMinimap } from './TimelineMinimap.jsx';
import { TurnView } from './TurnView.jsx';
import { composerSubmitRoute, resolveComposerDispatch } from '../lib/composerDispatch.js';
import { insertDictation } from '../lib/dictation.js';
import { formatDirectory } from '../lib/format.js';
import {
  buildQuestionAnswers,
  deriveQuestionProgress,
  pendingFormItems,
  questionDraftKey,
  setQuestionCustomAnswer,
  toggleQuestionOption,
} from '../lib/pendingUserInput.js';
import {
  matchSlashCommands,
  parseSlashCommand,
  parseSpawnCommand,
  parseWorkflowImplementCommand,
  parseWorkflowCreateCommand,
} from '../lib/slashCommands.js';
import { clearDraft, readDraft, writeDraft } from '../lib/threadDrafts.js';
import { dictationSubmitCopy, dictationSubmitMode } from '../lib/voiceUi.js';

const api = window.golem;
const modLabel = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
const snapshotActiveId = (value) => value?.activeAgent?.id ?? value?.current?.id ?? null;
const paneStillBound = (value, paneId, threadId) => {
  if (!paneId) return false;
  const root = value?.workspace?.layout?.layout;
  if (!root) return false;
  const pane = findPane(root, paneId);
  return pane ? pane.threadId === (threadId ?? null) : false;
};

export function ThreadPane({
  snapshot,
  thread,
  mode = 'focused',
  targetId = null,
  paneId = null,
  project = null,
  draftKey = null,
  drafts,
  questionDrafts,
  voice,
  voiceKey = null,
  voiceActive = false,
  onVoiceFocus,
  dictationShortcut,
  onOpenSettings,
  onOpenFile,
  onFocus,
  onMaximize,
  onClear,
  onSpawned,
  onDraftChange,
  onError,
  error: externalError,
  spawnResetKey = 0,
}) {
  const focused = mode === 'focused';
  const paned = mode === 'pane';
  const placeholder = paned && !thread;
  const [text, setText] = useState(() => {
    if (!placeholder || draftKey === null || draftKey === undefined) return '';
    return readDraft(drafts, draftKey)?.text ?? '';
  });
  const [attachments, setAttachments] = useState(() => {
    if (!placeholder || draftKey === null || draftKey === undefined) return [];
    return readDraft(drafts, draftKey)?.attachments ?? [];
  });
  // Maximizing is handled by the pane header; accepted here for contract parity.
  void onMaximize;
  const [spawnMode, setSpawnMode] = useState(false);
  const [seenSpawnResetKey, setSeenSpawnResetKey] = useState(spawnResetKey);
  const [localError, setLocalError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [currentTurn, setCurrentTurn] = useState(-1);
  const [showScrollToEnd, setShowScrollToEnd] = useState(false);
  const [sending, setSending] = useState(false);
  const [answering, setAnswering] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [editingQueuedId, setEditingQueuedId] = useState(null);
  const [composerSpace, setComposerSpace] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState(null);
  const [commandActive, setCommandActive] = useState(0);
  const [commandDismissed, setCommandDismissed] = useState(false);
  const [, setQuestionDraftVersion] = useState(0);
  const [placeholderSelection, setPlaceholderSelection] = useState(null);
  const answeringRef = useRef(false);
  const queuedEditDraft = useRef(null);
  const queuedEditTarget = useRef(null);
  const editor = useRef(null);
  const scroll = useRef(null);
  const footer = useRef(null);
  const composer = useRef(null);
  const atBottom = useRef(true);
  const scrollingToEnd = useRef(false);
  const scrollToEndTimer = useRef(null);
  const pinnedTop = useRef(0);
  const dragDepth = useRef(0);
  const lastChat = useRef();
  const pickingFiles = useRef(false);
  const sendRef = useRef(null);
  const snapshotRef = useRef(snapshot);
  const insertDictationRef = useRef(null);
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

  const activeSnapshot = snapshot ?? {};
  const viewingAgent = focused && Boolean(activeSnapshot.activeAgent);
  const manager = useWorkflowManager();
  const picked = useRef(null);
  const [caret, setCaret] = useState(null);
  const agents = paned ? thread?.agents : activeSnapshot.agents;
  const workingAgentCount = viewingAgent ? 0 : (agents?.filter((agent) => agent.busy).length ?? 0);
  const models = activeSnapshot.models ?? [];
  const isNewThread =
    placeholder || (focused && !viewingAgent && activeSnapshot.drafts?.some((draft) => draft.id === thread?.id));
  const selection = placeholder
    ? placeholderSelection && { ...placeholderSelection.model, variant: placeholderSelection.variant }
    : thread?.selection;
  const selectionDisabled =
    selection &&
    activeSnapshot.providers?.some(
      (provider) => provider.instanceId === selectionInstanceId(selection) && provider.enabled === false,
    );
  const { model: selected, variant } = resolveNewThreadModel(
    selectionDisabled ? [] : models,
    selection ?? (isNewThread ? activeSnapshot.newThreadDefault : null),
  );
  const snapshotBusy = paned ? Boolean(thread?.busy) : Boolean(activeSnapshot.busy);
  const workflowPhase = viewingAgent ? null : activeSnapshot.workflows?.[thread?.id]?.phase;
  const workflowBusy = ['authoring', 'ready', 'running', 'review', 'failed', 'interrupted', 'stopping'].includes(
    workflowPhase,
  );
  const running = snapshotBusy || workflowBusy;
  const canSteer = !workflowBusy && (paned ? Boolean(thread?.canSteer) : Boolean(activeSnapshot.canSteer));
  if (!snapshotBusy && stopping) setStopping(false);
  const busy = running || sending;
  const compaction = paned
    ? thread?.compactionState?.status === 'completed'
      ? null
      : (thread?.compactionState ?? null)
    : activeSnapshot.compaction?.status === 'completed'
      ? null
      : activeSnapshot.compaction;
  const compactionMessage =
    compaction?.message ??
    {
      running: 'Compacting context…',
      stopped: 'Compaction stopped.',
      failed: 'The provider could not compact this session.',
    }[compaction?.status];
  const external = externalError ?? '';
  const useExternalError = focused && Boolean(onError) && externalError !== undefined;
  const localNoticeError = useExternalError ? external : localError || external;
  const error = focused
    ? localNoticeError || activeSnapshot.error || activeSnapshot.storageError
    : localError || external;
  const hasTurns = Boolean(thread?.turns?.length);
  const pendingForm = pendingFormItems(thread?.turns ?? [])[0] ?? null;
  const pendingQuestionKey = pendingForm && thread ? questionDraftKey(thread.id, pendingForm.id) : null;
  const questionDraft = pendingQuestionKey ? (questionDrafts?.[pendingQuestionKey] ?? null) : null;
  const questionAnswers = questionDraft?.answers ?? {};
  const questionProgress = pendingForm
    ? deriveQuestionProgress(pendingForm.questions, questionAnswers, questionDraft?.questionIndex ?? 0)
    : null;
  const activeQuestion = questionProgress?.activeQuestion ?? null;
  const questionActive = Boolean(activeQuestion);
  const spawnDisabled = viewingAgent || editingQueuedId !== null || sending || voice.sendPending;
  const spawnActive = spawnMode && !viewingAgent && editingQueuedId === null && !questionActive && !placeholder;
  const dictationSendMode = dictationSubmitMode({ phase: voice.phase, pendingSend: voice.sendPending });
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
        : placeholder
          ? 'Describe what the thread should do.'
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
  const commandPalette = commandQuery !== null;
  const choices =
    !commandPalette && !viewingAgent
      ? workflowChoices(caret?.text === text ? text.slice(0, caret.position) : text, manager.items)
      : null;
  const commandMatches = choices ?? matchSlashCommands(commandPalette ? commandQuery : text);
  const showCommands =
    !manager.active &&
    !placeholder &&
    !questionActive &&
    !pickerOpen &&
    editingQueuedId === null &&
    (commandPalette || (!commandDismissed && (choices !== null || commandMatches.length > 0)));
  const commandIndex = Math.min(commandActive, Math.max(0, commandMatches.length - 1));
  const spawnCommand = parseSpawnCommand(text);
  const workflowCreateCommand = parseWorkflowCreateCommand(text);
  const workflowImplementCommand = parseWorkflowImplementCommand(text);
  const workflowCommand = workflowCreateCommand
    ? { id: 'workflow-create', mode: 'create', ...workflowCreateCommand }
    : workflowImplementCommand
      ? { id: 'workflow-implement', mode: 'implement', ...workflowImplementCommand }
      : null;
  const inlineCommand = placeholder
    ? null
    : workflowCommand
      ? workflowCommand.id
      : spawnCommand
        ? 'spawn'
        : parseSlashCommand(text);
  const primaryAction = resolveComposerDispatch({
    running,
    canSteer,
    followUpBehavior: activeSnapshot.followUpBehavior ?? 'steer',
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
          ? running && canSteer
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
  const canAttach = placeholder || Boolean(thread);
  const workspaceName =
    project?.title?.trim() || (project?.workspaceRoot ? formatDirectory(project.workspaceRoot) : '');

  useEffect(() => {
    snapshotRef.current = snapshot;
  });

  useEffect(() => {
    insertDictationRef.current = insertDictationText;
  });

  if (spawnResetKey !== seenSpawnResetKey) {
    setSeenSpawnResetKey(spawnResetKey);
    if (spawnMode) setSpawnMode(false);
  }

  useEffect(() => {
    if (!thread || thread.id === lastChat.current) return;
    if (focused || lastChat.current) voice.cancel();
    const previousChatId = lastChat.current;
    if (editingQueuedId && queuedEditDraft.current && previousChatId) {
      writeDraft(drafts, previousChatId, {
        text: queuedEditDraft.current.text,
        attachments: queuedEditDraft.current.attachments,
      });
    }
    if (editingQueuedId) void api.cancelQueuedEdit(targetId ?? undefined).catch(() => {});
    queuedEditDraft.current = null;
    queuedEditTarget.current = null;
    setEditingQueuedId(null);
    lastChat.current = thread.id;
    const saved = draftKey !== null && draftKey !== undefined ? readDraft(drafts, draftKey) : null;
    setText(saved?.text ?? '');
    setAttachments(saved?.attachments ?? []);
    onDraftChange?.({ text: saved?.text ?? '', attachments: saved?.attachments ?? [] });
    setLocalError('');
    onError?.('');
    setCommandQuery(null);
    setCommandDismissed(false);
    setCommandActive(0);
    setSpawnMode(false);
    atBottom.current = true;
    scrollingToEnd.current = false;
    hideScrollToEndPill();
    setCurrentTurn(-1);
    if (editor.current && editor.current.offsetParent !== null) {
      if (focused || editor.current.closest('.workspace-pane.focused')) editor.current.focus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-run only when the chat id changes, not on every turn update
  }, [thread?.id]);

  useEffect(
    () => () => {
      const active = queuedEditTarget.current;
      if (!active) return;
      queuedEditTarget.current = null;
      void api.cancelQueuedEdit(active.targetId ?? undefined).catch(() => {});
    },
    [],
  );

  useEffect(() => {
    if (!placeholder) return;
    const area = editor.current;
    if (area && area.closest('.workspace-pane.focused')) area.focus();
  }, [placeholder]);

  useLayoutEffect(() => {
    if (atBottom.current) {
      pinToBottom();
      setCurrentTurn((thread?.turns?.length ?? 0) - 1);
    }
  }, [snapshot, thread, composerSpace, pinToBottom]);

  useEffect(() => () => clearTimeout(scrollToEndTimer.current), []);

  useEffect(() => {
    const area = footer.current;
    if (!area) return undefined;
    const update = () => setComposerSpace(area.offsetHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(area);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const threadElement = scroll.current?.querySelector('.thread');
    if (!threadElement) return undefined;
    const observer = new ResizeObserver(pinToBottom);
    observer.observe(threadElement);
    return () => observer.disconnect();
  }, [thread?.id, hasTurns, pinToBottom]);

  const resizeEditor = useCallback(() => {
    const area = editor.current;
    if (!area) return;
    if (!area.value) {
      area.style.height = '';
      return;
    }
    if (!area.clientWidth) return;
    area.style.height = '0';
    area.style.height = Math.min(area.scrollHeight, 176) + 'px';
  }, []);

  useEffect(() => {
    resizeEditor();
  }, [displayedText, resizeEditor]);

  useEffect(() => {
    const area = editor.current;
    if (!area) return undefined;
    let width = area.clientWidth;
    const observer = new ResizeObserver(() => {
      const next = area.clientWidth;
      if (next === width) return;
      width = next;
      if (next) resizeEditor();
    });
    observer.observe(area);
    return () => observer.disconnect();
  }, [resizeEditor]);

  useEffect(() => {
    if (!onVoiceFocus || !voiceActive) return undefined;
    const insert = (transcript) => insertDictationRef.current?.(transcript) ?? { inserted: false };
    onVoiceFocus(voiceKey, insert);
    return () => onVoiceFocus(voiceKey, null);
  }, [onVoiceFocus, voiceKey, voiceActive]);

  useEffect(() => {
    if (!focused) return undefined;
    const onKeyDown = (event) => {
      if (
        event.target instanceof Element &&
        event.target.closest('.settings-dialog, .usage-dialog, .changes-dialog, .workflow-dialog')
      )
        return;
      if (
        !(event.target instanceof Element) ||
        event.target === document.body ||
        event.target === document.documentElement
      )
        return;
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key === '/') {
        if (questionActive) return;
        if (event.repeat) return;
        event.preventDefault();
        setPickerOpen(false);
        setCommandQuery('/');
        setCommandActive(busy ? 2 : 0);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [focused, questionActive, busy]);

  function reportError(message) {
    if (!useExternalError) setLocalError(message);
    onError?.(message);
  }

  function clearError() {
    if (!useExternalError) setLocalError('');
    onError?.('');
  }

  async function run(action) {
    clearError();
    try {
      await action();
    } catch (failure) {
      reportError(failure.message);
    }
  }

  function notifyDraft(value) {
    onDraftChange?.(value);
  }

  function draft(value, files, remember = true) {
    setText(value);
    setAttachments(files);
    notifyDraft({ text: value, attachments: files });
    if (remember && draftKey !== null && draftKey !== undefined) {
      writeDraft(drafts, draftKey, { text: value, attachments: files });
    }
  }

  function activateComposer() {
    if (paneId) onFocus?.(paneId);
    if (onVoiceFocus) {
      onVoiceFocus(voiceKey, (transcript) => insertDictationRef.current?.(transcript) ?? { inserted: false });
    }
  }

  async function startQueuedEdit(item) {
    if (sending || editingQueuedId !== null) return;
    clearError();
    try {
      await api.beginQueuedEdit(item.id, targetId ?? undefined);
    } catch (failure) {
      reportError(failure.message);
      return;
    }
    queuedEditDraft.current = { text, attachments };
    queuedEditTarget.current = { id: item.id, targetId: targetId ?? undefined };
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
    queuedEditTarget.current = null;
    setEditingQueuedId(null);
    draft(previous?.text ?? '', previous?.attachments ?? []);
    void api.cancelQueuedEdit(targetId ?? undefined).catch((failure) => reportError(failure.message));
    requestAnimationFrame(() => editor.current?.focus());
  }

  async function saveQueuedEdit(snapshotValue = { text, attachments }) {
    if (!editingQueuedId || sending) return;
    const previous = queuedEditDraft.current;
    setSending(true);
    clearError();
    try {
      await api.editQueued(
        editingQueuedId,
        { text: snapshotValue.text, attachments: snapshotValue.attachments },
        targetId ?? undefined,
      );
      queuedEditDraft.current = null;
      queuedEditTarget.current = null;
      setEditingQueuedId(null);
      draft(previous?.text ?? '', previous?.attachments ?? []);
      requestAnimationFrame(() => editor.current?.focus());
    } catch (failure) {
      reportError(failure.message);
    } finally {
      setSending(false);
    }
  }

  async function addFiles(load, count) {
    if (pickingFiles.current || voice.sendPending) return;
    const limit = 6 - attachments.length;
    if (limit < 1 || count > limit) {
      reportError('Attach up to six files.');
      return;
    }
    pickingFiles.current = true;
    const id = thread?.id;
    const remember = editingQueuedId === null;
    const latest = remember
      ? ((draftKey !== null && draftKey !== undefined ? readDraft(drafts, draftKey) : null) ?? { text, attachments })
      : { text, attachments };
    await run(async () => {
      const added = await load(limit);
      if (!added.length) return;
      if (paned) {
        if (!paneStillBound(snapshotRef.current, paneId, placeholder ? null : id)) return;
      } else if (!placeholder && snapshotActiveId(snapshotRef.current) !== id) {
        return;
      }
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
    const latestSnapshot = snapshotRef.current ?? snapshot;
    const record = paned ? thread : (latestSnapshot.activeAgent ?? latestSnapshot.current ?? thread);
    const form = pendingFormItems(record?.turns ?? [])[0] ?? null;
    if (!form) return null;
    const key = questionDraftKey(record.id, form.id);
    const stored = questionDrafts?.[key];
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
    if (!questionDrafts) return;
    questionDrafts[key] = entry;
    setQuestionDraftVersion((value) => value + 1);
  }

  function removeQuestionDraft(key) {
    if (!questionDrafts) return;
    delete questionDrafts[key];
    setQuestionDraftVersion((value) => value + 1);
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
    clearError();
    try {
      await api.reply({ id: formId, answer, ...(targetId ? { chatId: targetId } : {}) });
      removeQuestionDraft(key);
    } catch (failure) {
      reportError(failure.message);
    } finally {
      answeringRef.current = false;
      setAnswering(false);
    }
  }

  async function submitSpawn(query, { attachments: files = [], draftId: targetDraftId } = {}) {
    if (viewingAgent) {
      reportError('Spawn new agents from the main thread.');
      return false;
    }
    if (!selected) {
      reportError('Choose an available model.');
      return false;
    }
    const spawnDraftId = targetDraftId ?? thread?.id;
    setSending(true);
    let spawned = false;
    await run(async () => {
      await api.agents.spawn({
        query: query ?? '',
        model: { id: selected.id, providerID: selected.providerID, instanceId: selected.instanceId, variant },
        attachments: files,
        ...(targetId ? { chatId: targetId } : {}),
      });
      await onSpawned?.(targetId ?? spawnDraftId ?? null);
      if (spawnDraftId) clearDraft(drafts, spawnDraftId);
      const stillBound = paned
        ? paneStillBound(snapshotRef.current, paneId, thread?.id ?? null)
        : (snapshotRef.current ? snapshotActiveId(snapshotRef.current) : thread?.id) === spawnDraftId;
      if (stillBound) {
        setText('');
        setAttachments([]);
        notifyDraft({ text: '', attachments: [] });
      }
      dismissCommands(true);
      spawned = true;
    });
    setSending(false);
    return spawned;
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
    if (placeholder) {
      if (parseWorkflowCreateCommand(draftText) || parseWorkflowImplementCommand(draftText)) {
        reportError('Open a thread before running a workflow command.');
        return;
      }
      if (!selected || sending || (!draftText.trim() && !draftAttachments.length)) return;
      setSending(true);
      clearError();
      atBottom.current = true;
      scrollingToEnd.current = false;
      hideScrollToEndPill();
      setCurrentTurn(-1);
      try {
        await api.workspace.sendThread({
          projectId: project?.id,
          paneId,
          text: draftText,
          attachments: draftAttachments,
          model: { id: selected.id, providerID: selected.providerID, instanceId: selected.instanceId, variant },
        });
        if (draftKey !== null && draftKey !== undefined) clearDraft(drafts, draftKey);
        setText('');
        setAttachments([]);
        notifyDraft({ text: '', attachments: [] });
        dismissCommands(true);
        requestAnimationFrame(() => editor.current?.focus());
      } catch (failure) {
        reportError(failure.message);
      } finally {
        setSending(false);
      }
      return;
    }
    const draftWorkflowCreate = parseWorkflowCreateCommand(draftText);
    const draftWorkflowImplement = parseWorkflowImplementCommand(draftText);
    const draftWorkflow = draftWorkflowCreate
      ? { id: 'workflow-create', mode: 'create', ...draftWorkflowCreate }
      : draftWorkflowImplement
        ? { id: 'workflow-implement', mode: 'implement', ...draftWorkflowImplement }
        : null;
    const route = composerSubmitRoute({
      questionActive,
      editingQueued: editingQueuedId !== null,
      inlineCommand: draftWorkflow ? draftWorkflow.id : inlineCommand,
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
      await executeCommand(draftWorkflow?.id ?? inlineCommand, false, draftText, draftAttachments);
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
      running,
      canSteer,
      followUpBehavior: activeSnapshot.followUpBehavior ?? 'steer',
      alternate,
    });
    const submitted = { text: draftText, attachments: draftAttachments };
    setSending(true);
    clearError();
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
        ...(targetId ? { chatId: targetId } : {}),
      });
      requestAnimationFrame(() => editor.current?.focus());
    } catch (failure) {
      reportError(failure.message);
      if (!editor.current?.value) draft(submitted.text, submitted.attachments);
    } finally {
      setSending(false);
    }
  }

  useLayoutEffect(() => {
    sendRef.current = send;
  });

  async function stop() {
    if (stopping || placeholder) return;
    setStopping(true);
    await run(() => api.stop(targetId ?? undefined));
    setStopping(false);
  }

  function commandUnavailable(id) {
    if (id === 'stop') return !busy ? 'No operation is running.' : stopping ? 'Stopping…' : '';
    if (id === 'spawn') return viewingAgent ? 'Spawn new agents from the main thread.' : '';
    if ((id === 'workflow-create' || id === 'workflow-implement') && (placeholder || viewingAgent))
      return 'Open a root thread to use Workflow.';
    if (id === 'clear') return '';
    if (busy) return 'Stop the current operation first.';
    if (id === 'compact' && !thread?.session) return 'Send a message before compacting.';
    if ((id === 'model' || id === 'compact' || id === 'workflow-create' || id === 'workflow-implement') && !selected)
      return 'Choose an available model.';
    return '';
  }

  function dismissCommands(restoreFocus = false) {
    setCommandQuery(null);
    setCommandDismissed(true);
    if (restoreFocus) editor.current?.focus();
  }

  async function executeCommand(id, palette, submittedText = text, submittedAttachments = attachments) {
    if (id.startsWith('pick-')) {
      const item = choices?.find((c) => c.id === id)?.item;
      if (!item) return;
      picked.current = { ...item, chatId: thread.id };
      draft(replaceWorkflowName(submittedText, item.name), submittedAttachments);
      setCaret(null);
      dismissCommands(true);
      return;
    }
    if (id === 'workflow-create' || id === 'workflow-implement') {
      const chatId = targetId ?? thread?.id;
      if (!chatId || viewingAgent) return reportError('Open a root thread first.');
      const create = id === 'workflow-create';
      const query = (create ? parseWorkflowCreateCommand : parseWorkflowImplementCommand)(submittedText)?.query;
      if (create && (palette || !query)) {
        if (!palette && !submittedAttachments.length) draft('', []);
        manager.create();
        dismissCommands();
        return;
      }
      if (!create && (palette || !query)) {
        picked.current = null;
        draft('/workflow-implement ', submittedAttachments);
        setCommandQuery(null);
        setCommandDismissed(false);
        setCommandActive(0);
        requestAnimationFrame(() => editor.current?.focus());
        return;
      }
      const arg = create ? null : workflowArgument(query);
      const definition = arg && manager.items.find((item) => workflowNameKey(item.name) === workflowNameKey(arg.name));
      if (!create && (!definition || !arg.prompt)) return reportError('Choose a workflow and enter a task.');
      const pin = picked.current;
      if (
        !create &&
        pin &&
        pin.chatId === chatId &&
        pin.name === arg.name &&
        (pin.id !== definition.id || pin.revision !== definition.revision)
      )
        return reportError('Workflow changed. Select it again.');
      if (!selected || sending) return reportError('Choose an available model.');
      setSending(true);
      clearError();
      try {
        const original = drafts.get(draftKey);
        await api.workflow.start({
          chatId,
          mode: create ? 'create' : 'implement',
          workflowId: definition?.id,
          expectedRevision: definition?.revision,
          prompt: create ? query : arg.prompt,
          attachments: submittedAttachments,
          model: { id: selected.id, providerID: selected.providerID, instanceId: selected.instanceId, variant },
        });
        if (drafts.get(draftKey) === original) {
          drafts.delete(draftKey);
          if (lastChat.current === chatId) {
            picked.current = null;
            draft('', [], false);
            dismissCommands();
          }
        }
      } catch (e) {
        reportError(e.message);
      } finally {
        setSending(false);
      }
      return;
    }
    if (id === 'spawn') {
      if (viewingAgent) {
        reportError('Spawn new agents from the main thread.');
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
      reportError(unavailable);
      return;
    }
    if (id === 'stop') {
      dismissCommands(true);
      await stop();
      return;
    }
    if (id === 'model') {
      if (!palette) draft('', []);
      clearError();
      dismissCommands();
      setPickerOpen(true);
      return;
    }
    setSending(true);
    await run(async () => {
      if (id === 'clear') {
        await onClear?.();
        if (draftKey !== null && draftKey !== undefined) clearDraft(drafts, draftKey);
        setText('');
        setAttachments([]);
        setSpawnMode(false);
        notifyDraft({ text: '', attachments: [] });
      } else {
        await api.compact(
          {
            id: selected.id,
            providerID: selected.providerID,
            instanceId: selected.instanceId,
            variant,
          },
          targetId ?? undefined,
        );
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
    if ((event.key === 'Enter' || (choices && event.key === 'Tab')) && !event.shiftKey) {
      event.preventDefault();
      const entry = commandMatches[commandIndex];
      if (entry) void executeCommand(entry.id, palette);
      return true;
    }
    return false;
  }

  function jumpToTurn(index) {
    const area = scroll.current;
    const target = area?.querySelectorAll('[data-turn]')[index];
    if (!target) return;
    const atEnd = index === (thread?.turns?.length ?? 0) - 1;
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

  function insertDictationText(transcript) {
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
        if (!target || document.querySelector('.settings-dialog')) return;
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
      if (!next || document.querySelector('.settings-dialog')) return;
      next.focus();
      next.setSelectionRange(result.selection.start, result.selection.end);
    });
    return {
      inserted: true,
      text: result.text,
      attachments,
      target: editingQueuedId !== null ? `queued:${editingQueuedId}` : 'draft',
    };
  }

  const welcome = !hasTurns && (
    <div className="composer-welcome">
      <ThreadSplashLogo />
      <h1 className="composer-heading">{workspaceName ? `New Session on ${workspaceName}` : 'New Session'}</h1>
    </div>
  );

  return (
    <>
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
          {!focused && !hasTurns && <div className="workspace-pane-welcome">{welcome}</div>}
          {thread?.turns?.length > 0 && (
            <section className="thread" aria-label="Conversation">
              {thread.turns.map((turn) => (
                <TurnView
                  key={turn.id}
                  chatId={thread.id}
                  turn={turn}
                  onReply={(input) => void run(() => api.reply(targetId ? { ...input, chatId: targetId } : input))}
                  onError={reportError}
                  onOpenFile={onOpenFile}
                />
              ))}
              <div aria-hidden="true" style={{ height: composerSpace }} />
            </section>
          )}
        </div>
        {showScrollToEnd && thread?.turns?.length > 0 && (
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
              {(thread?.queue?.length ?? 0) > 0 && (
                <span className="scroll-to-end-summary">· {thread.queue.length} queued</span>
              )}
            </button>
          </div>
        )}
        {focused && thread?.turns?.length > 1 && (
          <TimelineMinimap key={thread.id} turns={thread.turns} current={currentTurn} onJump={jumpToTurn} />
        )}
      </main>

      <footer className={`footer${!focused && !hasTurns ? ' workspace-pane-empty-footer' : ''}`} ref={footer}>
        <div className="composer-region">
          {focused && welcome}
          {error && (
            <div className="notice" role="alert">
              <CircleAlert size={15} />
              <span>{error}</span>
              {activeSnapshot.connection === 'offline' && (
                <button className="notice-action" type="button" onClick={() => void run(() => api.refresh())}>
                  Retry
                </button>
              )}
              {activeSnapshot.storageRecoverable && (
                <button
                  className="notice-action"
                  type="button"
                  onClick={() => void run(() => api.recoverStorage())}
                  title="The unreadable file is kept as a backup"
                >
                  Start fresh
                </button>
              )}
              {(useExternalError ? external : localError || external) && (
                <IconButton label="Dismiss notice" onClick={clearError}>
                  <X size={14} />
                </IconButton>
              )}
            </div>
          )}
          {!error && activeSnapshot.connection === 'ready' && !models.length && (
            <div className="notice" role="status">
              <CircleAlert size={15} />
              <span>
                {activeSnapshot.providers?.length &&
                activeSnapshot.providers.every((provider) => provider.enabled === false)
                  ? 'Enable a provider in Settings.'
                  : 'No models available. Check Settings → Providers for connection details.'}
              </span>
              <button className="notice-action" type="button" onClick={() => void run(() => api.refresh())}>
                Refresh
              </button>
            </div>
          )}
          <QueuedMessages
            queue={thread?.queue ?? []}
            queueHeld={Boolean(thread?.queueHeld)}
            busy={busy}
            canSteer={canSteer}
            editingId={editingQueuedId}
            onSendNow={(id) => void run(() => api.sendQueuedNow(id, targetId ?? undefined))}
            onEdit={startQueuedEdit}
            onRemove={(id) => void run(() => api.removeQueued(id, targetId ?? undefined))}
            onReorder={(id, beforeId) => void run(() => api.reorderQueued(id, beforeId, targetId ?? undefined))}
            onCancelEdit={cancelQueuedEdit}
            pendingSend={voice.sendPending}
          />
          {editingQueuedId && (
            <div className="queue-edit-status">
              <Pencil size={12} aria-hidden="true" />
              <span>Editing queued message</span>
              <button type="button" className="notice-action" disabled={voice.sendPending} onClick={cancelQueuedEdit}>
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
              <span className={compaction.status === 'running' ? 'shimmer-text' : undefined}>{compactionMessage}</span>
            </div>
          )}
          {voiceActive && <VoiceNotice voice={voice} onOpenSettings={onOpenSettings} />}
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
          <div role="status">
            {workingAgentCount > 0 && (
              <div className="composer-agent-activity">
                <Bot size={14} aria-hidden="true" />
                <span>
                  {workingAgentCount} {workingAgentCount === 1 ? 'agent' : 'agents'} working
                </span>
                <BrailleSpinner />
              </div>
            )}
          </div>
          <form
            ref={composer}
            className={'composer' + (dragging && !questionActive ? ' dragging' : '')}
            onPointerDown={activateComposer}
            onFocus={activateComposer}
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
            {voiceActive && <ComposerDictationPill voice={voice} />}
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
                showCommands && !commandPalette && commandMatches.length > 0
                  ? 'slash-command-' + commandMatches[commandIndex].id
                  : undefined
              }
              onSelect={(event) => {
                const value = event.currentTarget.value;
                if (value.startsWith('/workflow-implement ')) {
                  const position = event.currentTarget.selectionStart;
                  setCaret({ text: value, position });
                  if (position < value.length) setCommandDismissed(false);
                }
              }}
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
                  disabled={!canAttach || voice.sendPending}
                  onClick={() => void addFiles((limit) => api.pickFiles(limit), 0)}
                >
                  <Paperclip size={17} />
                </IconButton>
              )}
              {!questionActive && (
                <ComposerVoice voice={voice} shortcutLabel={dictationShortcut} onOpenSettings={onOpenSettings} />
              )}
              {!questionActive && !placeholder && (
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
              {!viewingAgent &&
                (workflowBusy ||
                  workflowPhase === 'authoring-failed' ||
                  activeSnapshot.workflows?.[thread?.id]?.draftId) && (
                  <button type="button" className="workflow-launch" onClick={() => manager.showRun(thread.id, paneId)}>
                    {activeSnapshot.workflows[thread.id].draftId
                      ? 'Draft ready'
                      : workflowPhase === 'review'
                        ? 'Review workflow'
                        : workflowPhase}
                  </button>
                )}
              <div className="toolbar-spacer"></div>
              <ModelPicker
                models={models}
                selected={selected}
                variant={variant}
                permission={thread?.permission}
                permissions={placeholder ? [] : activeSnapshot.permissions}
                open={pickerOpen}
                onOpenChange={setPickerOpen}
                disabled={busy || !models.length || editingQueuedId !== null || questionActive || voice.sendPending}
                onPick={(model, effort) => {
                  if (placeholder) {
                    setPlaceholderSelection({ model, variant: effort });
                    return;
                  }
                  void run(() =>
                    api.pick(
                      {
                        providerID: model.providerID,
                        id: model.id,
                        instanceId: model.instanceId,
                        variant: effort,
                      },
                      targetId ?? undefined,
                    ),
                  );
                }}
                onPermission={(level) => {
                  if (placeholder) return;
                  void run(() => api.permission(level, targetId ?? undefined));
                }}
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
              ) : busy && !placeholder ? (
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
                        if ((event.ctrlKey || event.metaKey) && running && canSteer) {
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
              emptyMessage={
                choices
                  ? manager.items.length
                    ? 'No matching workflows'
                    : 'No saved workflows in this project'
                  : undefined
              }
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
    </>
  );
}
