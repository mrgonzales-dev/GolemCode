import assert from 'node:assert/strict';
import { test } from 'node:test';
import { workflowPreviewModel } from '../src/renderer/lib/workflowPreview.js';

test('preview model handles empty snapshots', () => {
  assert.deepEqual(workflowPreviewModel(null), { nodes: [], edges: [], entryId: '', phase: null });
  assert.deepEqual(workflowPreviewModel({ graph: null, run: { phase: 'review' } }).nodes, []);
});

test('preview model highlights the actual path and current node without changing source data', () => {
  const graph = {
    entryId: 'a',
    nodes: [
      { id: 'a', kind: 'process', label: 'A very long workflow step label that should be shortened', x: 10, y: 20 },
      { id: 'b', kind: 'boolean', label: 'Check', x: 180, y: 20 },
      { id: 'c', kind: 'review', label: 'Review', x: 350, y: 20 },
    ],
    edges: [
      { from: 'a', to: 'b', exit: 'next' },
      { from: 'b', to: 'c', exit: 'true' },
      { from: 'b', to: 'a', exit: 'false' },
    ],
  };
  const snapshot = { graph, run: { phase: 'running', nodeId: 'b', path: ['a', 'b'] } };
  const model = workflowPreviewModel(snapshot);
  assert.equal(model.nodes[0].label, graph.nodes[0].label);
  assert.ok(model.nodes[0].shortLabel.length < graph.nodes[0].label.length);
  assert.equal(model.nodes[0].entry, true);
  assert.equal(model.nodes[0].visited, true);
  assert.equal(model.nodes[1].current, true);
  assert.equal(model.edges[0].visited, true);
  assert.equal(model.edges[1].visited, false);
  assert.equal(model.edges[2].visited, false);
  assert.equal(model.phase, 'running');
  assert.equal(graph.nodes[0].shortLabel, undefined);
});
