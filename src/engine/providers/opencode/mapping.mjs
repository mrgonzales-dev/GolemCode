import { providerCapabilities } from '../contracts.mjs';
import { supportsBackgroundCompaction } from './catalog.mjs';

const text = (value, fallback) => (typeof value === 'string' && value.trim() ? value.trim() : fallback);

const PERMISSION_RULES = {
  supervised: [
    { action: 'shell', resource: '*', effect: 'ask' },
    { action: 'edit', resource: '*', effect: 'ask' },
    { action: 'external_directory', resource: '*', effect: 'ask' },
  ],
  'auto-accept-edits': [
    { action: 'shell', resource: '*', effect: 'ask' },
    { action: 'edit', resource: '*', effect: 'allow' },
    { action: 'external_directory', resource: '*', effect: 'ask' },
  ],
  'full-access': [
    { action: '*', resource: '*', effect: 'allow' },
    { action: 'question', resource: '*', effect: 'deny' },
  ],
};

const LEGACY_PERMISSIONS = { ask: 'supervised', auto: 'full-access', autonomous: 'full-access' };
const ERROR_LIMIT = 1500;

function permissionLevel(level) {
  const normalized = Object.hasOwn(LEGACY_PERMISSIONS, level) ? LEGACY_PERMISSIONS[level] : level;
  return Object.hasOwn(PERMISSION_RULES, normalized) ? normalized : 'full-access';
}

export function opencodePermissionRules(level) {
  return PERMISSION_RULES[permissionLevel(level)];
}

export function opencodeCapabilities(version) {
  return providerCapabilities({
    forkBeforeTurn: true,
    backgroundCompaction: supportsBackgroundCompaction(version),
  });
}

export function opencodeModels(models, instanceId = 'opencode') {
  return (models ?? []).map((model) => ({ ...model, instanceId, driver: 'opencode' }));
}

/** Strip GolemCode's provider-neutral metadata before sending a selection to OpenCode. */
export function nativeSelection(selection) {
  if (!selection || typeof selection !== 'object') throw new Error('Choose an available model.');
  const providerID = typeof selection.providerID === 'string' ? selection.providerID : '';
  const id = typeof selection.id === 'string' ? selection.id : '';
  if (!providerID || !id) throw new Error('Choose an available model.');
  return {
    providerID,
    id,
    ...(typeof selection.variant === 'string' && selection.variant ? { variant: selection.variant } : {}),
  };
}

/**
 * Map an OpenCode form into the normalized question shape used by the UI.
 * Mirrors T3 Code's supported OpenCode form subset (string + multiselect).
 */
export function mapOpenCodeForm(form) {
  const questions = [];
  for (const [index, field] of (form?.fields ?? []).entries()) {
    if (field.type === 'external') return { unsupported: 'a link to open' };
    if (field.type !== 'string' && field.type !== 'multiselect') {
      return { unsupported: `a ${field.type} value` };
    }
    if (field.hidden === true) return { unsupported: 'a hidden field' };
    if ((field.when?.length ?? 0) > 0) return { unsupported: 'a field that depends on another' };
    const header = text(field.title, `Question ${index + 1}`);
    const minItems = field.type === 'multiselect' ? (field.minItems ?? 0) : 0;
    const options = (field.options ?? []).map((option) => {
      const label = text(option.label, text(option.value, 'Option'));
      return {
        label,
        description: text(option.description, label),
        ...(option.value !== undefined ? { value: option.value } : {}),
      };
    });
    questions.push({
      id: field.key,
      header,
      question: text(field.description, header),
      options,
      multiSelect: field.type === 'multiselect',
      allowCustomAnswer: field.custom === true || options.length === 0,
      ...(field.required === true || minItems > 0 ? { required: true } : {}),
      ...(minItems > 1 ? { minSelections: minItems } : {}),
    });
  }
  return { questions };
}

/** Serialize normalized question answers into OpenCode's form answer map. */
export function mapOpenCodeAnswers(form, answers) {
  const answer = {};
  for (const field of form?.fields ?? []) {
    const raw = answers?.[field.key];
    const values = (Array.isArray(raw) ? raw : [raw]).filter(
      (value) => typeof value === 'string' && value.trim().length > 0,
    );
    if (field.type === 'multiselect' && (Array.isArray(raw) || values.length > 0)) {
      answer[field.key] = values;
    } else if (values.length > 0) {
      answer[field.key] = values.join(', ');
    }
  }
  return answer;
}

function boundedMessage(value, fallback) {
  return String(value || fallback).slice(0, ERROR_LIMIT);
}

function mapRequestResolution(type, event, data, threadId) {
  const requestId = data.requestID ?? data.id;
  if (requestId === undefined || requestId === null) return null;
  if (type === 'permission.replied') {
    const decision = ['once', 'always', 'reject'].includes(data.reply) ? data.reply : undefined;
    return {
      type: 'permission.resolved',
      ...(event.id !== undefined ? { id: event.id } : {}),
      threadId,
      ...(event.created !== undefined ? { created: event.created } : {}),
      requestId,
      ...(decision !== undefined ? { decision } : {}),
    };
  }
  if (type === 'form.replied' || type === 'form.cancelled') {
    const declined = type === 'form.cancelled' || data.reply === 'reject';
    return {
      type: 'question.resolved',
      ...(event.id !== undefined ? { id: event.id } : {}),
      threadId,
      ...(event.created !== undefined ? { created: event.created } : {}),
      requestId,
      ...(declined ? { declined: true } : {}),
    };
  }
  return null;
}

export function mapOpenCodeEvent(event, { threadId, sessionID, itemSessionID = sessionID } = {}) {
  if (!event?.type || !event.data || typeof event.data !== 'object') return null;
  const { type, data } = event;
  const base = (fields) => ({
    ...(event.id !== undefined ? { id: event.id } : {}),
    type: fields.type,
    threadId,
    ...(event.created !== undefined ? { created: event.created } : {}),
    ...fields,
  });
  const toolId = typeof data.id === 'string' || data.id !== undefined ? `tool:${itemSessionID}:${data.id}` : null;

  if (type === 'session.text.delta' || type === 'session.text.ended') {
    if (typeof data.assistantMessageID !== 'string') return null;
    const textId = `${data.assistantMessageID}:${data.ordinal}`;
    if (type === 'session.text.delta') return base({ type: 'text.delta', textId, delta: data.delta });
    return base({ type: 'text.completed', textId, text: data.text });
  }
  if (type === 'session.reasoning.delta' || type === 'session.reasoning.ended') {
    if (typeof data.assistantMessageID !== 'string') return null;
    const reasoningId = `reasoning:${data.assistantMessageID}:${data.ordinal}`;
    if (type === 'session.reasoning.delta') {
      return base({ type: 'reasoning.delta', reasoningId, delta: data.delta });
    }
    return base({ type: 'reasoning.completed', reasoningId, text: data.text });
  }
  if (type.startsWith('session.tool.')) {
    if (!toolId) return null;
    if (type === 'session.tool.input.started') {
      if (data.name === 'question') return null;
      return base({ type: 'tool.started', toolId, name: data.name || 'Tool' });
    }
    if (type === 'session.tool.called') return base({ type: 'tool.input', toolId, input: data.input });
    if (type === 'session.tool.input.ended') return base({ type: 'tool.input', toolId, input: data.text });
    if (type === 'session.tool.success') {
      return base({
        type: 'tool.completed',
        toolId,
        ...(data.content !== undefined ? { content: data.content } : {}),
        ...(data.metadata !== undefined ? { metadata: data.metadata } : {}),
      });
    }
    if (type === 'session.tool.failed') {
      const message = typeof data.error?.message === 'string' ? data.error.message : 'Tool failed';
      return base({
        type: 'tool.failed',
        toolId,
        error: { message },
        ...(data.content !== undefined ? { content: data.content } : {}),
        ...(data.metadata !== undefined ? { metadata: data.metadata } : {}),
      });
    }
    return null;
  }
  if (type === 'permission.asked') {
    return base({
      type: 'permission.requested',
      request: {
        id: data.id,
        name: data.action ?? data.name,
        resources: data.resources ?? [],
        save: data.save ?? [],
      },
    });
  }
  if (type === 'permission.replied' || type === 'form.replied' || type === 'form.cancelled') {
    return mapRequestResolution(type, event, data, threadId);
  }
  if (type === 'form.created') {
    const form = data.form;
    if (!form?.id) return null;
    const mapped = mapOpenCodeForm(form);
    const supported = 'questions' in mapped && mapped.questions.length > 0;
    const reason = 'unsupported' in mapped ? mapped.unsupported : 'an empty form';
    return base({
      type: 'question.requested',
      request: {
        id: form.id,
        title: form.title,
        questions: supported ? mapped.questions : [],
        ...(!supported ? { error: `GolemCode can't show ${reason}. The question was declined.` } : {}),
      },
    });
  }
  if (type === 'session.inbox.delivered') return base({ type: 'steer.delivered', steerId: data.inboxID });
  if (type === 'session.inbox.cancelled') return base({ type: 'steer.cancelled', steerId: data.inboxID });
  if (type.startsWith('session.compaction.')) {
    const reason = data.reason === 'manual' ? 'manual' : 'auto';
    const inputId = data.inputID;
    const inputField = inputId !== undefined && inputId !== null ? { inputId } : {};
    if (type === 'session.compaction.started') {
      return base({ type: 'compaction.started', reason, ...inputField });
    }
    if (type === 'session.compaction.ended') {
      return base({ type: 'compaction.completed', reason, ...inputField });
    }
    if (type === 'session.compaction.failed') {
      const message = typeof data.error?.message === 'string' && data.error.message ? data.error.message : undefined;
      return base({
        type: 'compaction.failed',
        reason,
        ...inputField,
        ...(message !== undefined ? { error: { message: boundedMessage(message) } } : {}),
      });
    }
    return null;
  }
  if (type === 'session.execution.succeeded') return base({ type: 'turn.completed', status: 'completed' });
  if (type === 'session.execution.interrupted') return base({ type: 'turn.completed', status: 'stopped' });
  if (type === 'session.execution.failed') {
    return base({
      type: 'turn.completed',
      status: 'failed',
      error: { message: boundedMessage(data.error?.message, 'The provider could not complete this turn.') },
    });
  }
  return null;
}
