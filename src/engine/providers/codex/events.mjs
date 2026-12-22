const FAILURE_MESSAGE_LIMIT = 1500;

function createdFrom(params) {
  for (const key of ['emittedAtMs', 'startedAtMs', 'completedAtMs']) {
    if (Number.isFinite(params?.[key])) return params[key];
  }
  return undefined;
}

function withCreated(event, created) {
  return created === undefined ? event : { ...event, created };
}

function textFromReasoning(item) {
  const summary = Array.isArray(item?.summary) ? item.summary : [];
  const content = Array.isArray(item?.content) ? item.content : [];
  return [...summary, ...content].filter((part) => typeof part === 'string' && part.length > 0).join('\n');
}

export function mapCodexNotification(method, params, context = {}) {
  const threadId = context.threadId;
  if (!threadId || !params || typeof params !== 'object') return [];
  const created = createdFrom(params);

  switch (method) {
    case 'item/agentMessage/delta':
    case 'item/plan/delta': {
      if (typeof params.delta !== 'string' || params.delta.length === 0) return [];
      return [
        withCreated(
          {
            type: 'text.delta',
            threadId,
            textId: typeof params.itemId === 'string' ? params.itemId : 'message',
            delta: params.delta,
          },
          created,
        ),
      ];
    }
    case 'item/reasoning/summaryTextDelta':
    case 'item/reasoning/textDelta': {
      if (typeof params.delta !== 'string' || params.delta.length === 0) return [];
      return [
        withCreated(
          {
            type: 'reasoning.delta',
            threadId,
            reasoningId: typeof params.itemId === 'string' ? params.itemId : 'reasoning',
            delta: params.delta,
          },
          created,
        ),
      ];
    }
    case 'item/started': {
      if (params.item?.type !== 'contextCompaction') return [];
      const compaction = context.compaction;
      return [
        withCreated(
          {
            type: 'compaction.started',
            threadId,
            reason: compaction ? 'manual' : 'auto',
            ...(compaction?.inputId ? { inputId: compaction.inputId } : {}),
          },
          created,
        ),
      ];
    }
    case 'item/completed': {
      const item = params.item;
      if (!item || typeof item !== 'object') return [];
      if (item.type === 'contextCompaction') {
        const compaction = context.compaction;
        return [
          withCreated(
            {
              type: 'compaction.completed',
              threadId,
              reason: compaction ? 'manual' : 'auto',
              ...(compaction?.inputId ? { inputId: compaction.inputId } : {}),
            },
            created,
          ),
        ];
      }
      if ((item.type === 'agentMessage' || item.type === 'plan') && typeof item.text === 'string') {
        if (typeof item.id !== 'string' || !item.id) return [];
        return [
          withCreated(
            {
              type: 'text.completed',
              threadId,
              textId: item.id,
              text: item.text,
            },
            created,
          ),
        ];
      }
      if (item.type === 'reasoning') {
        if (typeof item.id !== 'string' || !item.id) return [];
        const text = textFromReasoning(item);
        if (!text) return [];
        return [
          withCreated(
            {
              type: 'reasoning.completed',
              threadId,
              reasoningId: item.id,
              text,
            },
            created,
          ),
        ];
      }
      return [];
    }
    default:
      return [];
  }
}

export function mapCodexTurnCompleted(turn, context = {}) {
  const threadId = context.threadId;
  if (!threadId || !turn || typeof turn !== 'object') return null;
  if (turn.status === 'completed') {
    return { type: 'turn.completed', threadId, status: 'completed' };
  }
  if (turn.status === 'failed') {
    const raw = typeof turn.error?.message === 'string' ? turn.error.message.trim() : '';
    const message = (raw || 'The provider could not complete this turn.').slice(0, FAILURE_MESSAGE_LIMIT);
    return { type: 'turn.completed', threadId, status: 'failed', error: { message } };
  }
  if (turn.status === 'interrupted') {
    return { type: 'turn.completed', threadId, status: 'stopped' };
  }
  return null;
}
