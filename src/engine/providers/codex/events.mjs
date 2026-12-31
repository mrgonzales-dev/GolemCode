const FAILURE_MESSAGE_LIMIT = 1500;
const TOOL_OUTPUT_LIMIT = 20_000;
const PATCH_LIMIT = 40_000;
const FILE_CHANGE_LIMIT = 20;
const REQUEST_RESOURCE_LIMIT = 8;

function createdFrom(params) {
  for (const key of ['emittedAtMs', 'startedAtMs', 'completedAtMs']) {
    if (Number.isFinite(params?.[key])) return params[key];
  }
  return undefined;
}

function withCreated(event, created) {
  return created === undefined ? event : { ...event, created };
}

function clip(value, limit = TOOL_OUTPUT_LIMIT) {
  if (typeof value !== 'string') return undefined;
  return value.length > limit ? value.slice(0, limit) : value;
}

function safeJson(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

function textFromContent(content) {
  if (!Array.isArray(content)) return undefined;
  const parts = content
    .map((part) => {
      if (typeof part === 'string') return part;
      if (!part || typeof part !== 'object') return undefined;
      if (typeof part.text === 'string') return part.text;
      return undefined;
    })
    .filter((part) => typeof part === 'string' && part.length > 0);
  return parts.length ? clip(parts.join('\n')) : undefined;
}

function textFromReasoning(item) {
  const summary = Array.isArray(item?.summary) ? item.summary : [];
  const content = Array.isArray(item?.content) ? item.content : [];
  return [...summary, ...content].filter((part) => typeof part === 'string' && part.length > 0).join('\n');
}

function fileChangeStatus(kind) {
  const type = typeof kind === 'string' ? kind : kind?.type;
  if (type === 'add') return 'added';
  if (type === 'delete') return 'deleted';
  if (type === 'update') return 'modified';
  return undefined;
}

function toolName(item) {
  switch (item?.type) {
    case 'commandExecution':
      return 'shell';
    case 'fileChange':
      return 'write';
    case 'mcpToolCall':
      return item.server && item.tool ? `${item.server}.${item.tool}` : item.tool || item.server || 'tool';
    case 'dynamicToolCall':
      return [item.namespace, item.tool].filter(Boolean).join('.') || 'tool';
    case 'webSearch':
      return 'web_search';
    case 'imageView':
      return 'read';
    case 'collabAgentToolCall':
      return item.tool || 'agent';
    default:
      return undefined;
  }
}

function toolInput(item) {
  switch (item?.type) {
    case 'commandExecution':
      return { command: item.command ?? '' };
    case 'fileChange': {
      const paths = (Array.isArray(item.changes) ? item.changes : [])
        .map((change) => change?.path)
        .filter((path) => typeof path === 'string');
      return { filePath: paths.join(', ') };
    }
    case 'mcpToolCall':
    case 'dynamicToolCall':
      return item.arguments;
    case 'webSearch':
      return { query: item.query ?? '' };
    case 'imageView':
      return { filePath: item.path ?? '' };
    case 'collabAgentToolCall':
      return { prompt: item.prompt ?? '' };
    default:
      return undefined;
  }
}

function mapToolStarted(item, threadId, created) {
  if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id) return [];
  const name = toolName(item);
  if (!name) return [];
  const events = [
    withCreated(
      {
        type: 'tool.started',
        threadId,
        toolId: item.id,
        name,
      },
      created,
    ),
  ];
  const input = toolInput(item);
  if (input !== undefined) {
    events.push(
      withCreated(
        {
          type: 'tool.input',
          threadId,
          toolId: item.id,
          input,
        },
        created,
      ),
    );
  }
  return events;
}

function fileChangeMetadata(changes) {
  const files = (Array.isArray(changes) ? changes : []).slice(0, FILE_CHANGE_LIMIT).map((change) => {
    const path = typeof change?.path === 'string' ? change.path : '';
    const status = fileChangeStatus(change?.kind);
    return {
      file: path,
      path,
      ...(status ? { status } : {}),
      patch: typeof change?.diff === 'string' ? change.diff.slice(0, PATCH_LIMIT) : '',
    };
  });
  return { files };
}

function mapCommandCompletion(item, threadId, created) {
  const output = clip(item.aggregatedOutput);
  const content = output ? [{ type: 'text', text: output }] : undefined;
  const failed = item.status === 'failed' || item.status === 'declined';
  const base = {
    type: failed ? 'tool.failed' : 'tool.completed',
    threadId,
    toolId: item.id,
    ...(content ? { content } : {}),
  };
  if (failed) {
    const message =
      typeof item.exitCode === 'number' ? `Command failed with exit code ${item.exitCode}.` : 'Command did not finish.';
    return withCreated({ ...base, error: { message } }, created);
  }
  return withCreated(base, created);
}

function mapFileChangeCompletion(item, threadId, created) {
  const changes = Array.isArray(item.changes) ? item.changes : [];
  const paths = changes.map((change) => change?.path).filter((path) => typeof path === 'string');
  const summary = clip(paths.join('\n'));
  const content = summary ? [{ type: 'text', text: summary }] : undefined;
  const metadata = fileChangeMetadata(changes);
  const failed = item.status === 'failed' || item.status === 'declined';
  const base = {
    type: failed ? 'tool.failed' : 'tool.completed',
    threadId,
    toolId: item.id,
    ...(content ? { content } : {}),
    metadata,
  };
  if (failed) {
    return withCreated(
      {
        ...base,
        error: { message: item.status === 'declined' ? 'The file edit was declined.' : 'The file edit failed.' },
      },
      created,
    );
  }
  return withCreated(base, created);
}

function mapMcpCompletion(item, threadId, created) {
  const text = textFromContent(item.result?.content);
  const structured =
    item.result?.structuredContent !== null && item.result?.structuredContent !== undefined
      ? clip(safeJson(item.result.structuredContent))
      : undefined;
  const output = text ?? structured;
  const content = output ? [{ type: 'text', text: output }] : undefined;
  const failed = item.status === 'failed' || item.status === 'declined' || Boolean(item.error);
  const base = {
    type: failed ? 'tool.failed' : 'tool.completed',
    threadId,
    toolId: item.id,
    ...(content ? { content } : {}),
  };
  if (failed) {
    return withCreated({ ...base, error: { message: item.error?.message || 'The tool call failed.' } }, created);
  }
  return withCreated(base, created);
}

function mapDynamicCompletion(item, threadId, created) {
  const output = textFromContent(
    (Array.isArray(item.contentItems) ? item.contentItems : []).map((part) =>
      part?.type === 'inputText' && typeof part.text === 'string' ? { text: part.text } : undefined,
    ),
  );
  const content = output ? [{ type: 'text', text: output }] : undefined;
  const failed = item.status === 'failed' || item.status === 'declined' || item.success === false;
  const base = {
    type: failed ? 'tool.failed' : 'tool.completed',
    threadId,
    toolId: item.id,
    ...(content ? { content } : {}),
  };
  if (failed) {
    return withCreated({ ...base, error: { message: 'The tool call failed.' } }, created);
  }
  return withCreated(base, created);
}

function mapToolCompleted(item, threadId, created) {
  if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id || !toolName(item)) return [];
  let event;
  switch (item.type) {
    case 'commandExecution':
      event = mapCommandCompletion(item, threadId, created);
      break;
    case 'fileChange':
      event = mapFileChangeCompletion(item, threadId, created);
      break;
    case 'mcpToolCall':
      event = mapMcpCompletion(item, threadId, created);
      break;
    case 'dynamicToolCall':
      event = mapDynamicCompletion(item, threadId, created);
      break;
    case 'webSearch': {
      const output = item.results !== null && item.results !== undefined ? clip(safeJson(item.results)) : undefined;
      event = withCreated(
        {
          type: 'tool.completed',
          threadId,
          toolId: item.id,
          ...(output ? { content: [{ type: 'text', text: output }] } : {}),
        },
        created,
      );
      break;
    }
    case 'imageView':
      event = withCreated({ type: 'tool.completed', threadId, toolId: item.id }, created);
      break;
    case 'collabAgentToolCall': {
      const failed = item.status === 'failed' || item.status === 'declined';
      event = withCreated(
        {
          type: failed ? 'tool.failed' : 'tool.completed',
          threadId,
          toolId: item.id,
          ...(failed ? { error: { message: item.error?.message || 'The agent tool call failed.' } } : {}),
        },
        created,
      );
      break;
    }
    default:
      return [];
  }
  return [event];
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
      if (params.item?.type === 'contextCompaction') {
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
      return mapToolStarted(params.item, threadId, created);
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
        const events = [withCreated({ type: 'text.completed', threadId, textId: item.id, text: item.text }, created)];
        if (item.type === 'agentMessage') {
          const request = asyncQuestionRequest(item);
          if (request) events.push(withCreated({ type: 'question.requested', threadId, request }, created));
        }
        return events;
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
      return mapToolCompleted(item, threadId, created);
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

function compactResources(values) {
  const resources = [];
  const seen = new Set();
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    resources.push(trimmed);
    if (resources.length >= REQUEST_RESOURCE_LIMIT) break;
  }
  return resources;
}

function permissionProfileResources(permissions) {
  const resources = [];
  const fileSystem = permissions?.fileSystem;
  if (fileSystem && typeof fileSystem === 'object') {
    for (const access of ['read', 'write']) {
      const entries = Array.isArray(fileSystem[access]) ? fileSystem[access] : [];
      for (const entry of entries) {
        if (typeof entry === 'string' && entry.trim()) resources.push(`${access}: ${entry.trim()}`);
      }
    }
    if (Array.isArray(fileSystem.entries)) {
      for (const entry of fileSystem.entries) {
        if (!entry || typeof entry !== 'object') continue;
        const access = typeof entry.access === 'string' ? entry.access : '';
        const path = typeof entry.path === 'string' ? entry.path : '';
        if (access && path.trim()) resources.push(`${access}: ${path.trim()}`);
      }
    }
  }
  if (permissions?.network !== null && permissions?.network !== undefined) {
    const network = typeof permissions.network === 'string' ? permissions.network : safeJson(permissions.network);
    if (network) resources.push(`network: ${network}`);
  }
  return resources;
}

function normalizeQuestion(question) {
  if (!question || typeof question !== 'object' || typeof question.id !== 'string' || !question.id) return null;
  const header =
    typeof question.header === 'string' && question.header.trim()
      ? question.header.trim()
      : typeof question.question === 'string' && question.question.trim()
        ? question.question.trim()
        : 'Question';
  const prompt =
    typeof question.question === 'string' && question.question.trim()
      ? question.question.trim()
      : typeof question.header === 'string' && question.header.trim()
        ? question.header.trim()
        : 'Question';
  const options = (Array.isArray(question.options) ? question.options : [])
    .filter((option) => option && typeof option.label === 'string')
    .map((option) => ({
      label: option.label,
      value: option.label,
      description:
        typeof option.description === 'string' && option.description.trim() ? option.description : option.label,
    }));
  return {
    id: question.id,
    header,
    question: prompt,
    options,
    multiSelect: false,
    allowCustomAnswer: question.isOther === true,
    required: true,
  };
}

function asyncQuestionRequest(item) {
  if (!Array.isArray(item.questions)) return null;
  const id = 'codex-async:' + item.id;
  const questions = item.questions.flatMap((entry, index) => {
    const title = typeof entry?.title === 'string' ? entry.title.trim() : '';
    if (!title) return [];
    const labels = Array.isArray(entry.options)
      ? entry.options.map((option) => (typeof option === 'string' ? option.trim() : '')).filter(Boolean)
      : [];
    return [
      {
        id: id + ':' + index,
        header: title,
        question: title,
        options: Array.from(new Set(labels), (label) => ({ label, value: label })),
        multiSelect: false,
        allowCustomAnswer: true,
        required: true,
      },
    ];
  });
  return questions.length ? { id, title: 'Input requested', answerChannel: 'codex-async', questions } : null;
}

function normalizedQuestions(questions) {
  if (!Array.isArray(questions)) return [];
  return questions.map(normalizeQuestion).filter(Boolean);
}

export function describeCodexServerRequest(method, params = {}, requestId) {
  const id = `codex-request:${requestId}`;
  if (method === 'item/commandExecution/requestApproval' || method === 'execCommandApproval') {
    const command =
      typeof params?.command === 'string'
        ? params.command
        : Array.isArray(params?.command)
          ? params.command.join(' ')
          : Array.isArray(params?.commandActions)
            ? params.commandActions
                .map((action) => action?.command)
                .filter(Boolean)
                .join(' && ')
            : '';
    return {
      kind: 'permission',
      request: {
        id,
        name: 'Run command',
        resources: compactResources([command, params?.cwd, params?.reason]),
        save: ['command'],
      },
    };
  }
  if (method === 'item/fileChange/requestApproval' || method === 'applyPatchApproval') {
    return {
      kind: 'permission',
      request: {
        id,
        name: 'Edit files',
        resources: compactResources([params?.grantRoot, params?.reason]),
        save: ['file-change'],
      },
    };
  }
  if (method === 'item/permissions/requestApproval') {
    return {
      kind: 'permission',
      request: {
        id,
        name: 'Grant permissions',
        resources: compactResources([...permissionProfileResources(params?.permissions), params?.reason, params?.cwd]),
        save: ['permissions'],
      },
    };
  }
  if (method === 'mcpServer/elicitation/request') {
    return {
      kind: 'permission',
      request: {
        id,
        name: params?.serverName ? `Allow ${params.serverName}` : 'Allow tool access',
        resources: compactResources([params?.message, params?.url]),
        save: [],
      },
    };
  }
  if (method === 'item/tool/requestUserInput') {
    return {
      kind: 'question',
      request: {
        id,
        title: 'Input requested',
        questions: normalizedQuestions(params?.questions),
      },
    };
  }
  return null;
}

function normalizedDecision(decision) {
  if (decision === 'once' || decision === 'accept') return 'accept';
  if (decision === 'always' || decision === 'acceptForSession' || decision === 'acceptAlways') {
    return 'acceptForSession';
  }
  if (decision === 'reject' || decision === 'decline') return 'decline';
  if (decision === 'cancel') return 'cancel';
  return 'decline';
}

export function codexPermissionReply(method, decision, params = {}) {
  const normalized = normalizedDecision(decision);
  if (method === 'execCommandApproval' || method === 'applyPatchApproval') {
    if (normalized === 'accept') return 'approved';
    if (normalized === 'acceptForSession') return 'approved_for_session';
    if (normalized === 'cancel') return 'abort';
    return { denied: { rejection: 'User declined the request.' } };
  }
  if (method === 'item/permissions/requestApproval') {
    if (normalized === 'accept' || normalized === 'acceptForSession') {
      return {
        permissions: params?.permissions ?? {},
        scope: normalized === 'accept' ? 'turn' : 'session',
      };
    }
    return { permissions: {}, scope: 'turn' };
  }
  if (method === 'mcpServer/elicitation/request') {
    const action =
      normalized === 'accept' || normalized === 'acceptForSession'
        ? 'accept'
        : normalized === 'cancel'
          ? 'cancel'
          : 'decline';
    return { action, content: null, _meta: null };
  }
  return { decision: normalized };
}

export function codexUserInputResponse(answers) {
  const result = {};
  if (answers && typeof answers === 'object' && !Array.isArray(answers)) {
    for (const [questionId, value] of Object.entries(answers)) {
      if (value === null || value === undefined) continue;
      const values = Array.isArray(value) ? value : [value];
      const list = values
        .filter((entry) => entry !== null && entry !== undefined)
        .map((entry) => (typeof entry === 'string' ? entry : String(entry)))
        .filter((entry) => entry.length > 0);
      if (list.length > 0) result[questionId] = { answers: list };
    }
  }
  return { answers: result };
}
