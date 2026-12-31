import { randomUUID } from 'node:crypto';
import { PROVIDER_ERROR_CODES, isProviderError } from '../providers/contracts.mjs';
import { isProjectDraft } from './projects.mjs';
import { withRuntimeInstructions } from './runtimeInstructions.mjs';

export function persistQueue(chat, chatRecord = chat.activeRecord()) {
  if (isProjectDraft(chat, chatRecord.id)) return;
  chat.persist((store) => store.saveQueue(chatRecord));
}

export function enqueuePrepared(chat, prepared, chatRecord = chat.activeRecord()) {
  const item = {
    id: randomUUID(),
    text: prepared.prompt,
    attachments: prepared.attachments,
    selection: prepared.selection,
    created: Date.now(),
  };
  chatRecord.queue.push(item);
  persistQueue(chat, chatRecord);
  chat.emit();
  return item;
}

export function prepareQueuedMessage(chat, item) {
  return chat.resolveMessage({ text: item.text, attachments: item.attachments, model: item.selection });
}

export function beginQueuedEdit(chat, id, chatId) {
  const chatRecord = chatId ? chat.targetRecord(chatId) : chat.activeRecord();
  const item = chatRecord.queue.find((entry) => entry.id === id);
  if (!item) throw new Error('Queued message is unavailable.');
  if (chat.queueEdit && (chat.queueEdit.chatId !== chatRecord.id || chat.queueEdit.id !== id))
    throw new Error('Finish editing the other queued message first.');
  chat.queueEdit = { chatId: chatRecord.id, id };
  chat.emit();
  return item;
}

export function cancelQueuedEdit(chat, chatId) {
  if (!chat.queueEdit) return;
  if (chatId && chat.queueEdit.chatId !== chatId) return;
  const editChatId = chat.queueEdit.chatId;
  chat.queueEdit = null;
  chat.emit();
  let chatRecord = null;
  try {
    chatRecord = chat.targetRecord(editChatId);
  } catch {
    chatRecord = (chat.agents ?? []).find((agent) => agent.id === editChatId) ?? null;
  }
  if (chatRecord) scheduleDrain(chat, chatRecord);
}

export function removeQueued(chat, id, chatId) {
  const chatRecord = chatId ? chat.targetRecord(chatId) : chat.activeRecord();
  const index = chatRecord.queue.findIndex((item) => item.id === id);
  if (index === -1) throw new Error('Queued message is unavailable.');
  chatRecord.queue.splice(index, 1);
  if (chat.queueEdit?.chatId === chatRecord.id && chat.queueEdit.id === id) chat.queueEdit = null;
  persistQueue(chat, chatRecord);
  chat.emit();
}

export function editQueued(chat, id, { text, attachments = [] } = {}, chatId) {
  const chatRecord = chatId ? chat.targetRecord(chatId) : chat.activeRecord();
  const item = chatRecord.queue.find((entry) => entry.id === id);
  if (!item) throw new Error('Queued message is unavailable.');
  const prepared = chat.resolveMessage({ text, attachments, model: item.selection });
  item.text = prepared.prompt;
  item.attachments = prepared.attachments;
  const wasEditing = chat.queueEdit?.chatId === chatRecord.id && chat.queueEdit.id === id;
  if (wasEditing) chat.queueEdit = null;
  persistQueue(chat, chatRecord);
  chat.emit();
  if (wasEditing) scheduleDrain(chat, chatRecord);
  return item;
}

export function reorderQueued(chat, id, beforeId, chatId) {
  const chatRecord = chatId ? chat.targetRecord(chatId) : chat.activeRecord();
  const from = chatRecord.queue.findIndex((item) => item.id === id);
  if (from === -1) throw new Error('Queued message is unavailable.');
  if (beforeId === id) return;
  if (beforeId != null && !chatRecord.queue.some((item) => item.id === beforeId))
    throw new Error('Queued message is unavailable.');
  const [item] = chatRecord.queue.splice(from, 1);
  if (beforeId == null) chatRecord.queue.push(item);
  else {
    const target = chatRecord.queue.findIndex((entry) => entry.id === beforeId);
    chatRecord.queue.splice(target, 0, item);
  }
  persistQueue(chat, chatRecord);
  chat.emit();
}

export function scheduleDrain(chat, chatRecord = chat.activeRecord()) {
  if (!chatRecord || chat.closing || chatRecord.queueHeld || !chatRecord.queue?.length) return;
  if (chat.workflow?.locked(chatRecord.id) || chat.runs?.get(chatRecord.id) || chat.resumePendingFor(chatRecord))
    return;
  if (chat.queueEdit?.chatId === chatRecord.id) return;
  queueMicrotask(() => {
    if (!chatRecord || chat.closing || chatRecord.queueHeld || !chatRecord.queue?.length) return;
    if (chat.workflow?.locked(chatRecord.id) || chat.runs?.get(chatRecord.id) || chat.resumePendingFor(chatRecord))
      return;
    if (chat.queueEdit?.chatId === chatRecord.id) return;
    void drainQueue(chat, chatRecord);
  });
}

export async function drainQueue(chat, chatRecord = chat.activeRecord()) {
  chat.draining ??= new Set();
  if (
    !chatRecord ||
    chat.closing ||
    chat.draining.has(chatRecord.id) ||
    chat.workflow?.locked(chatRecord.id) ||
    chat.runs?.get(chatRecord.id) ||
    chat.resumePendingFor(chatRecord) ||
    chat.readOnlyRecords
  ) {
    return;
  }
  if (!chatRecord.queue?.length || chatRecord.queueHeld) return;
  if (chat.isProviderDisabled?.(chatRecord.queue[0].selection)) return;
  if (chat.queueEdit?.chatId === chatRecord.id) return;
  chat.draining.add(chatRecord.id);
  try {
    const item = chatRecord.queue[0];
    chatRecord.queue.shift();
    persistQueue(chat, chatRecord);
    chat.emit();
    try {
      const prepared = prepareQueuedMessage(chat, item);
      await chat.startTurn(prepared, chatRecord);
    } catch (error) {
      chatRecord.queue.unshift(item);
      chatRecord.queueHeld = true;
      persistQueue(chat, chatRecord);
      chat.persistChat(chatRecord);
      chat.error = error.message;
      chat.emit();
    }
  } finally {
    chat.draining.delete(chatRecord.id);
  }
}

export async function sendQueuedNow(chat, id, chatId) {
  const chatRecord = chatId ? chat.targetRecord(chatId) : chat.activeRecord();
  const index = chatRecord.queue.findIndex((item) => item.id === id);
  if (index === -1) throw new Error('Queued message is unavailable.');
  if (chat.workflow?.locked(chatRecord.id)) throw new Error('Wait for the workflow to finish.');
  if (chat.queueEdit?.chatId === chatRecord.id) throw new Error('Finish editing the queued message first.');
  if (chat.resumePendingFor(chatRecord)) {
    throw new Error('Wait for the current operation to finish before sending this message.');
  }
  const item = chatRecord.queue[index];
  const prepared = prepareQueuedMessage(chat, item);
  const run = chat.runs?.get(chatRecord.id);
  if (run) {
    if (!chat.steerable(chatRecord))
      throw new Error('Wait for the current operation to finish before sending this message.');
    chatRecord.queue.splice(index, 1);
    persistQueue(chat, chatRecord);
    chat.emit();
    try {
      return await steerMessage(chat, run, prepared, { promoted: true });
    } catch (error) {
      chatRecord.queue.splice(index, 0, item);
      persistQueue(chat, chatRecord);
      chat.emit();
      throw error;
    }
  }
  chatRecord.queue.splice(index, 1);
  chatRecord.queueHeld = false;
  persistQueue(chat, chatRecord);
  chat.persistChat(chatRecord);
  chat.emit();
  try {
    return await chat.startTurn(prepared, chatRecord);
  } catch (error) {
    chatRecord.queue.splice(index, 0, item);
    chatRecord.queueHeld = true;
    persistQueue(chat, chatRecord);
    chat.persistChat(chatRecord);
    chat.emit();
    throw error;
  }
}

export async function steerMessage(chat, run, prepared, { promoted = false } = {}) {
  const inboxID = 'msg_golem_steer_' + randomUUID();
  const item = {
    id: 'steer:' + inboxID,
    kind: 'steer',
    text: prepared.prompt,
    attachments: prepared.names,
    ...(prepared.media?.length ? { images: prepared.media.map(({ id, name, mime }) => ({ id, name, mime })) } : {}),
    status: 'pending',
    created: Date.now(),
    ...(promoted ? { promoted: true } : {}),
  };
  if (prepared.media?.length) chat.persist((store) => store.saveMedia(run.turn.id, prepared.media));
  run.turn.items.push(item);
  run.steers.set(inboxID, item);
  chat.emit();
  const userText = withRuntimeInstructions(
    [prepared.prompt, prepared.context].filter(Boolean).join('\n\n') || 'See attached image.',
  );
  const providerThread = run.providerThread;
  try {
    if (!providerThread) throw new Error('The provider session is unavailable.');
    await chat.registry.steer({
      instanceId: providerThread.instanceId,
      threadId: run.chat.id,
      nativeThreadId: providerThread.nativeThreadId ?? run.chat.session,
      steerId: inboxID,
      message: {
        text: userText,
        ...(prepared.files.length ? { files: prepared.files } : {}),
      },
    });
    if (chat.runs.get(run.chat.id) === run && run.turn.items.includes(item)) chat.persistItem(run.turn, item);
    return { steered: true };
  } catch (error) {
    run.steers.delete(inboxID);
    const index = run.turn.items.indexOf(item);
    if (index !== -1) {
      run.turn.items.splice(index, 1);
      if (run.chat.turns.includes(run.turn)) chat.persistTurn(run.chat, run.turn);
    }
    const requeue =
      chat.runs.get(run.chat.id) !== run ||
      isProviderError(error, PROVIDER_ERROR_CODES.REQUEST_GONE) ||
      isProviderError(error, PROVIDER_ERROR_CODES.NOT_FOUND) ||
      isProviderError(error, PROVIDER_ERROR_CODES.UNSUPPORTED) ||
      error?.status === 404 ||
      error?.status === 409;
    if (requeue) {
      const queued = enqueuePrepared(chat, prepared, run.chat);
      chat.emit();
      scheduleDrain(chat, run.chat);
      return { queued: true, id: queued.id };
    }
    chat.emit();
    throw error;
  }
}

export async function sendMessage(chat, { text, attachments = [], model, mode = 'auto', chatId }) {
  const target = chat.targetRecord(chatId);
  const run = chat.runs.get(target.id);
  const workflowLocked = chat.workflow?.locked(target.id);
  if (run || workflowLocked || chat.resumePendingFor(target)) {
    const prepared = chat.resolveMessage({ text, attachments, model });
    if (!workflowLocked && run && mode === 'steer' && chat.steerable(target)) return steerMessage(chat, run, prepared);
    const item = enqueuePrepared(chat, prepared, target);
    return { queued: true, id: item.id };
  }
  const prepared = chat.resolveMessage({ text, attachments, model });
  return chat.startTurn(prepared, target);
}
