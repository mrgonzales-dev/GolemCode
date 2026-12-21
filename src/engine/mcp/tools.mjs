const rootScope = (scope) => scope.role === 'root' && scope.conversationId === scope.rootChatId;

const agentIdSchema = {
  type: 'object',
  properties: {
    agentId: { type: 'string', minLength: 1, description: 'Agent id returned by spawn_agent.' },
  },
  required: ['agentId'],
  additionalProperties: false,
};

function requireTask(args = {}) {
  const task = args.task;
  if (typeof task !== 'string' || !task.trim()) throw new Error('spawn_agent requires a non-empty task.');
  if (task.length > 64_000) throw new Error('Keep the message under 64,000 characters.');
  return task;
}

function optionalTitle(args = {}) {
  if (args.title === undefined) return undefined;
  if (typeof args.title !== 'string' || !args.title.trim()) {
    throw new Error('Agent title must be a non-empty string.');
  }
  return args.title;
}

function optionalModel(args = {}) {
  if (args.model === undefined) return undefined;
  if (!args.model || typeof args.model !== 'object' || Array.isArray(args.model)) {
    throw new Error('Model selection must be an object with providerID and id.');
  }
  const { providerID, id, variant } = args.model;
  if (typeof providerID !== 'string' || !providerID || typeof id !== 'string' || !id) {
    throw new Error('Model selection must include providerID and id.');
  }
  if (variant !== undefined && typeof variant !== 'string') {
    throw new Error('Model effort must be a string.');
  }
  return { providerID, id, ...(variant ? { variant } : {}) };
}

function requireAgentId(args = {}) {
  if (typeof args.agentId !== 'string' || !args.agentId.trim()) {
    throw new Error('agentId must be a non-empty string.');
  }
  return args.agentId.trim();
}

export function registerMcpTools(mcp, { chat } = {}) {
  if (!mcp || typeof mcp.registerTool !== 'function') throw new Error('MCP service is required.');
  if (!chat || typeof chat.requestSummaryRegeneration !== 'function') throw new Error('Chat is required.');
  if (typeof chat.requestTitleRegeneration !== 'function') throw new Error('Chat is required.');
  mcp.registerTool({
    name: 'regenerate_summary',
    description:
      'Regenerate the current thread summary from its conversation using the thread model. Returns immediately while generation runs in the background.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    available: rootScope,
    handle: (_args, scope) => {
      const outcome = chat.requestSummaryRegeneration(scope.conversationId);
      return { chatId: scope.conversationId, ...outcome };
    },
  });
  mcp.registerTool({
    name: 'regenerate_title',
    description:
      'Regenerate the current chat sidebar title from its conversation using the chat model. Works as soon as the chat has a user message.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    available: rootScope,
    handle: async (_args, scope) => ({
      chatId: scope.conversationId,
      ...chat.requestTitleRegeneration(scope.conversationId),
    }),
  });
  mcp.registerTool({
    name: 'spawn_agent',
    description:
      'Start a GolemCode sub-agent in parallel for a delegated task. Use when the user asks to delegate or parallelize work; do not call repeatedly for the same task. The child inherits context from this thread and runs independently. Returns immediately with an agentId; do not poll in a loop because completion wakes this thread with a result note. Use agent_status for status, agent_cancel to stop it, and agent_remove to delete a stopped agent. Root thread only.',
    inputSchema: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          minLength: 1,
          maxLength: 64_000,
          description: 'Task for the child agent. Include all instructions it needs.',
        },
        title: {
          type: 'string',
          minLength: 1,
          description: 'Optional short title for the agent. Defaults to the task text.',
        },
        model: {
          type: 'object',
          properties: {
            providerID: { type: 'string', minLength: 1 },
            id: { type: 'string', minLength: 1 },
            variant: { type: 'string' },
          },
          required: ['providerID', 'id'],
          additionalProperties: false,
          description: 'Optional model override. Defaults to inheriting the parent model.',
        },
      },
      required: ['task'],
      additionalProperties: false,
    },
    available: rootScope,
    handle: async (args, scope) => {
      const task = requireTask(args);
      const title = optionalTitle(args);
      const model = optionalModel(args);
      const result = await chat.spawnAgentForRoot({
        parentId: scope.rootChatId,
        query: task,
        ...(title !== undefined ? { title } : {}),
        ...(model ? { model } : {}),
      });
      return {
        agentId: result.id,
        title: result.title,
        status: result.status,
        parentId: result.parentId,
      };
    },
  });
  mcp.registerTool({
    name: 'agent_status',
    description:
      'Check a GolemCode sub-agent spawned from this root thread. Returns status, busy, latest visible result, and latest error when present. Owner-scoped to the credential root.',
    inputSchema: agentIdSchema,
    available: rootScope,
    handle: (args, scope) => {
      const agentId = requireAgentId(args);
      return chat.agentStatusForRoot({ parentId: scope.rootChatId, agentId });
    },
  });
  mcp.registerTool({
    name: 'agent_cancel',
    description:
      'Stop and cancel a GolemCode sub-agent spawned from this root thread, including its active run or pending auto-resume. Owner-scoped to the credential root.',
    inputSchema: agentIdSchema,
    available: rootScope,
    handle: async (args, scope) => {
      const agentId = requireAgentId(args);
      return chat.cancelAgentForRoot({ parentId: scope.rootChatId, agentId });
    },
  });
  mcp.registerTool({
    name: 'agent_remove',
    description:
      'Delete a stopped GolemCode sub-agent spawned from this root thread. Call agent_cancel first if it is still running. Owner-scoped to the credential root.',
    inputSchema: agentIdSchema,
    available: rootScope,
    handle: (args, scope) => {
      const agentId = requireAgentId(args);
      return chat.removeAgentForRoot({ parentId: scope.rootChatId, agentId });
    },
  });
  return mcp;
}
