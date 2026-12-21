export function registerMcpTools(mcp, { chat } = {}) {
  if (!mcp || typeof mcp.registerTool !== 'function') {
    throw new Error('registerMcpTools requires an MCP service.');
  }
  if (!chat || typeof chat.requestTitleRegeneration !== 'function') {
    throw new Error('registerMcpTools requires a chat controller.');
  }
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
}
