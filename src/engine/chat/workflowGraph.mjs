export function validateWorkflowGraph(graph) {
  if (
    !graph ||
    !Array.isArray(graph.nodes) ||
    !Array.isArray(graph.edges) ||
    !graph.nodes.length ||
    graph.nodes.length > 64 ||
    graph.edges.length > 128
  ) {
    throw new Error('Add between 1 and 64 workflow nodes.');
  }
  const nodes = new Map();
  for (const { id, kind, label, instruction, x, y } of graph.nodes) {
    if (
      typeof id !== 'string' ||
      !id ||
      id.length > 100 ||
      nodes.has(id) ||
      !['process', 'boolean', 'review'].includes(kind) ||
      typeof label !== 'string' ||
      !label.trim() ||
      label.length > 120 ||
      typeof instruction !== 'string' ||
      !instruction.trim() ||
      instruction.length > 8000 ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      Math.abs(x) > 10000 ||
      Math.abs(y) > 10000
    ) {
      throw new Error('Each node needs a unique ID, label, instructions, and a valid position.');
    }
    nodes.set(id, { id, kind, label, instruction, x, y });
  }
  const exits = new Map([...nodes.keys()].map((id) => [id, new Map()]));
  const edges = graph.edges.map(({ from, to, exit }) => {
    const allowed = nodes.get(from)?.kind === 'boolean' ? ['true', 'false'] : ['next'];
    if (!nodes.has(from) || !nodes.has(to) || !allowed.includes(exit) || exits.get(from).has(exit)) {
      throw new Error('Connect each exit to at most one existing node.');
    }
    exits.get(from).set(exit, to);
    return { from, to, exit };
  });
  for (const node of nodes.values()) {
    if (node.kind === 'boolean' && exits.get(node.id).size !== 2) {
      throw new Error('Connect both exits on every Boolean node.');
    }
  }
  const visiting = new Set();
  const visited = new Set();
  function visit(id) {
    if (visiting.has(id)) throw new Error('Workflow connections cannot form a loop.');
    if (visited.has(id)) return;
    visiting.add(id);
    for (const to of exits.get(id).values()) visit(to);
    visiting.delete(id);
    visited.add(id);
  }
  if (!nodes.has(graph.entryId)) throw new Error('Choose an entry node.');
  visit(graph.entryId);
  if (visited.size !== nodes.size) throw new Error('Connect every node to the entry.');
  return { entryId: graph.entryId, nodes: [...nodes.values()], edges };
}

export function parseWorkflowResult(kind, text) {
  const lines = String(text ?? '')
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim());
  const markers = lines.filter((line) => /^WORKFLOW_(DONE|TRUE|FALSE)$/.test(line));
  if (markers.length !== 1 || markers[0] !== lines.at(-1)) return null;
  if (kind === 'process' && markers[0] === 'WORKFLOW_DONE') return 'next';
  if (kind === 'boolean' && markers[0] === 'WORKFLOW_TRUE') return 'true';
  if (kind === 'boolean' && markers[0] === 'WORKFLOW_FALSE') return 'false';
  return null;
}
