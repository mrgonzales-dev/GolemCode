import { randomUUID } from 'node:crypto';
import { DEFAULT_PROVIDER_INSTANCE, selectionInstanceId } from '../providers/contracts.mjs';
import { permissionLevel } from './permissions.mjs';
import { buildSessionSummaryContext, hasSessionSummaryContext } from './summary.mjs';

export function legacyProviderThreadId(chatId) {
  return 'legacy:' + chatId;
}

export function hydrateProviderThreads(record) {
  if (!Array.isArray(record.providerThreads)) record.providerThreads = [];
  if (!record.providerThreads.length && record.session) {
    const created = record.created ?? record.updated ?? Date.now();
    const updated = record.updated ?? record.created ?? Date.now();
    record.providerThreads.push({
      id: legacyProviderThreadId(record.id),
      chatId: record.id,
      instanceId: DEFAULT_PROVIDER_INSTANCE,
      driver: DEFAULT_PROVIDER_INSTANCE,
      nativeThreadId: record.session,
      selection: record.selection ?? null,
      permission: permissionLevel(record.permission ?? 'full-access'),
      status: 'idle',
      created,
      updated,
    });
  }
  if (record.providerThreads.length) {
    if (!record.providerThreads.some((thread) => thread?.id === record.activeProviderThreadId)) {
      record.activeProviderThreadId = record.providerThreads.at(-1)?.id ?? null;
    }
  } else {
    record.activeProviderThreadId = null;
  }
  return record.providerThreads;
}

export function activeProviderThread(record) {
  const threads = hydrateProviderThreads(record);
  return threads.find((thread) => thread?.id === record.activeProviderThreadId) ?? null;
}

export function createProviderThreadRecord(chatId, selection, { permission = 'full-access', directory } = {}) {
  const now = Date.now();
  const instanceId = selectionInstanceId(selection);
  return {
    id: randomUUID(),
    chatId,
    instanceId,
    driver: selection?.driver ?? instanceId,
    nativeThreadId: null,
    selection,
    permission: permissionLevel(permission),
    status: 'idle',
    ...(directory !== undefined ? { directory } : {}),
    created: now,
    updated: now,
  };
}

export function activateProviderThread(record, thread, nativeThreadId = thread.nativeThreadId) {
  record.activeProviderThreadId = thread.id;
  thread.nativeThreadId = nativeThreadId;
  record.session = nativeThreadId;
  thread.updated = Date.now();
  return thread;
}

export function setProviderThreadNative(record, thread, nativeThreadId) {
  thread.nativeThreadId = nativeThreadId;
  thread.updated = Date.now();
  if (record.activeProviderThreadId === thread.id) record.session = nativeThreadId;
  return thread;
}

export function selectProviderThreadForTurn(record, selection, directory) {
  hydrateProviderThreads(record);
  const active = activeProviderThread(record);
  if (
    active &&
    active.instanceId === selectionInstanceId(selection) &&
    (!active.directory || active.directory === directory)
  ) {
    return { providerThread: active, switched: false, previous: null };
  }
  const providerThread = createProviderThreadRecord(record.id, selection, {
    permission: record.permission ?? 'full-access',
    directory,
  });
  record.providerThreads.push(providerThread);
  activateProviderThread(record, providerThread, null);
  return {
    providerThread,
    switched: Boolean(active),
    previous: active ?? null,
  };
}

export function buildProviderHandoff(record, { agents = [] } = {}) {
  if (!record || !hasSessionSummaryContext(record, { agents })) return null;
  const context = buildSessionSummaryContext(record, { agents });
  if (!context || !context.trim()) return null;
  return (
    'Continue this conversation in a new provider session. Use this prior GolemCode thread context and do not repeat completed work.\n\n' +
    context
  );
}
