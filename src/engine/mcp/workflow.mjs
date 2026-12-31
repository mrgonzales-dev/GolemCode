export function registerWorkflowTools(mcp, workflow) {
  const tools = [
    ['get', 'workflow_get', 'Read this thread’s graph, revision, and lock state.'],
    ['save', 'workflow_save_graph', 'Replace this thread’s graph. During authoring, updates the staged candidate.'],
    ['clear', 'workflow_clear_graph', 'Clear the unlocked graph or the staged candidate.'],
    [
      'select',
      'workflow_select_candidate',
      'Select the current candidate revision for execution after this authoring turn succeeds.',
    ],
  ];
  for (const [action, name, description] of tools) {
    const properties = action === 'get' ? {} : { expectedRevision: { type: 'integer', minimum: 0 } };
    if (action === 'save') properties.graph = { type: 'object' };
    mcp.registerTool({
      name,
      description,
      inputSchema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
      // Provider sessions may cache tool discovery. The live toggle is enforced on every call.
      available: (scope) => scope.role === 'root' && scope.conversationId === scope.rootChatId,
      handle: (args, scope) => workflow.tool(scope.rootChatId, action, args),
    });
  }
}
