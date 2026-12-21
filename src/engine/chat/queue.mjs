import { randomUUID } from 'node:crypto';
import { isProjectDraft } from './projects.mjs';

export function persistQueue(chat, chatRecord = chat.current) {
  if (isProjectDraft(chat, chatRecord.id)) return;
  chat.persist((store) => store.saveQueue(chatRecord));
}

export function enqueuePrepared(chat, prepared, chatRecord = chat.current) {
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

export function beginQueuedEdit(chat, id) {
  const chatRecord = chat.current;
  const item = chatRecord.queue.find((entry) => entry.id === id);
  if (!item) throw new Error('Queued message is unavailable.');
  if (chat.queueEdit && (chat.queueEdit.chatId !== chatRecord.id || chat.queueEdit.id !== id))
    throw new Error('Finish editing the other queued message first.');
  chat.queueEdit = { chatId: chatRecord.id, id };
  chat.emit();
  return item;
}

export function cancelQueuedEdit(chat) {
  if (!chat.queueEdit) return;
  chat.queueEdit = null;
  chat.emit();
  scheduleDrain(chat, chat.current);
}

export function removeQueued(chat, id) {
  const chatRecord = chat.current;
  const index = chatRecord.queue.findIndex((item) => item.id === id);
  if (index === -1) throw new Error('Queued message is unavailable.');
  chatRecord.queue.splice(index, 1);
  if (chat.queueEdit?.chatId === chatRecord.id && chat.queueEdit.id === id) chat.queueEdit = null;
  persistQueue(chat, chatRecord);
  chat.emit();
}

export function editQueued(chat, id, { text, attachments = [] } = {}) {
  const chatRecord = chat.current;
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

export function reorderQueued(chat, id, beforeId) {
  const chatRecord = chat.current;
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

export function scheduleDrain(chat, chatRecord = chat.current) {
  if (chat.closing || chatRecord !== chat.current || chatRecord.queueHeld || !chatRecord.queue?.length) return;
  if (chat.run || chat.resumePending) return;
  if (chat.queueEdit?.chatId === chatRecord.id) return;
  queueMicrotask(() => {
    if (chat.closing || chatRecord !== chat.current || chatRecord.queueHeld || !chatRecord.queue?.length) return;
    if (chat.run || chat.resumePending) return;
    if (chat.queueEdit?.chatId === chatRecord.id) return;
    void drainQueue(chat);
  });
}

export async function drainQueue(chat) {
  if (chat.closing || chat.draining || chat.run || chat.resumePending || chat.readOnlyRecords) return;
  const chatRecord = chat.current;
  if (!chatRecord.queue?.length || chatRecord.queueHeld) return;
  if (chat.queueEdit?.chatId === chatRecord.id) return;
  chat.draining = true;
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
    chat.draining = false;
  }
}

export async function sendQueuedNow(chat, id) {
  const chatRecord = chat.current;
  const index = chatRecord.queue.findIndex((item) => item.id === id);
  if (index === -1) throw new Error('Queued message is unavailable.');
  if (chat.queueEdit?.chatId === chatRecord.id) throw new Error('Finish editing the queued message first.');
  if (chat.resumePending) throw new Error('Wait for the current operation to finish before sending this message.');
  const item = chatRecord.queue[index];
  const prepared = prepareQueuedMessage(chat, item);
  if (chat.run) {
    if (!chat.steerable()) throw new Error('Wait for the current operation to finish before sending this message.');
    chatRecord.queue.splice(index, 1);
    persistQueue(chat, chatRecord);
    chat.emit();
    try {
      return await steerMessage(chat, chat.run, prepared, { promoted: true });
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
    status: 'pending',
    created: Date.now(),
    ...(promoted ? { promoted: true } : {}),
  };
  run.turn.items.push(item);
  run.steers.set(inboxID, item);
  chat.emit();
  const userText = [prepared.prompt, prepared.context].filter(Boolean).join('\n\n') || 'See attached image.';
  try {
    await chat.adapter.steer(run.chat.session, inboxID, {
      text: userText,
      ...(prepared.files.length ? { files: prepared.files } : {}),
    });
    if (chat.run === run && run.turn.items.includes(item)) chat.persistItem(run.turn, item);
    return { steered: true };
  } catch (error) {
    run.steers.delete(inboxID);
    const index = run.turn.items.indexOf(item);
    if (index !== -1) {
      run.turn.items.splice(index, 1);
      if (run.chat.turns.includes(run.turn)) chat.persistTurn(run.chat, run.turn);
    }
    if (chat.run !== run || error.status === 404 || error.status === 409) {
      const queued = enqueuePrepared(chat, prepared, run.chat);
      chat.emit();
      scheduleDrain(chat, run.chat);
      return { queued: true, id: queued.id };
    }
    chat.emit();
    throw error;
  }
}

export async function sendMessage(chat, { text, attachments = [], model, mode = 'auto' }) {
  if (chat.run || chat.resumePending) {
    const prepared = chat.resolveMessage({ text, attachments, model });
    if (chat.run && mode === 'steer' && chat.steerable()) return steerMessage(chat, chat.run, prepared);
    const item = enqueuePrepared(chat, prepared, chat.current);
    return { queued: true, id: item.id };
  }
  const prepared = chat.resolveMessage({ text, attachments, model });
  return chat.startTurn(prepared, chat.current);
}
