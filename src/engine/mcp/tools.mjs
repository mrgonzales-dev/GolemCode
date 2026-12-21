export function registerMcpTools(mcp, { chat } = {}) {
  if (!mcp || typeof mcp.registerTool !== 'function') throw new Error('MCP service is required.');
  if (!chat || typeof chat.requestSummaryRegeneration !== 'function') throw new Error('Chat is required.');
  if (typeof chat.requestTitleRegeneration !== 'function') throw new Error('Chat is required.');
  mcp.registerTool({
    name: 'regenerate_summary',
    description:
      'Regenerate the current thread summary from its conversation using the thread model. Returns immediately while generation runs in the background.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    available: (scope) => scope.role === 'root' && scope.conversationId === scope.rootChatId,
    handle: (_args, scope) => {
      const outcome = chat.requestSummaryRegeneration(scope.conversationId);
      return { chatId: scope.conversationId, ...outcome };
    },
  });
  mcp.registerTool({
    name: 'regenerate_title',
    description:
      'Regenerate the current chat sidebar title from its conversation using the chat model. Call only after enough context, such as a completed assistant reply.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    available: (scope) => scope.role === 'root' && scope.conversationId === scope.rootChatId,
    handle: async (_args, scope) => ({
      chatId: scope.conversationId,
      ...chat.requestTitleRegeneration(scope.conversationId),
    }),
  });
  return mcp;
}
