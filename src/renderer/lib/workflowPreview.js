const shortLabel = (label, kind) => {
  const text = typeof label === 'string' ? label.trim() : '';
  const limit = kind === 'process' ? 18 : kind === 'review' ? 7 : 10;
  return text.length > limit ? text.slice(0, limit - 1).trimEnd() + '…' : text;
};

export function workflowPreviewModel(snapshot) {
  const graph = snapshot?.graph;
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  const path = Array.isArray(snapshot?.run?.path) ? snapshot.run.path : [];
  return {
    entryId: graph?.entryId ?? '',
    phase: snapshot?.run?.phase ?? null,
    nodes: nodes.map((node) => ({
      ...node,
      shortLabel: shortLabel(node.label, node.kind),
      entry: node.id === graph.entryId,
      visited: path.includes(node.id),
      current: node.id === snapshot?.run?.nodeId,
    })),
    edges: edges.map((edge) => ({
      ...edge,
      visited: path.some((id, index) => id === edge.from && path[index + 1] === edge.to),
    })),
  };
}
