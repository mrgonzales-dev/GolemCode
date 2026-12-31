export function registerWorkflowTools(mcp, workflow) {
  const tools = [
    ['get', 'workflow_get', 'Read the current workflow creation candidate.'],
    ['save', 'workflow_save_graph', 'Update the staged graph during workflow creation.'],
    ['clear', 'workflow_clear_graph', 'Clear the staged creation candidate.'],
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
      handle: (args, scope) => {
        if (workflow.read(scope.rootChatId).run?.phase !== 'authoring')
          throw Error('Workflow tools require an active /workflow-create turn.');
        return workflow.tool(scope.rootChatId, action, args);
      },
    });
  }
}
