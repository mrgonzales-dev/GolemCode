import assert from 'node:assert/strict';
import { test } from 'node:test';
import { graphBounds, fitWorkflowViewport, zoomWorkflowViewport } from '../src/renderer/lib/workflowViewport.js';

test('empty and malformed graphs have finite bounds and fit', () => {
  const empty = graphBounds({ nodes: [] });
  assert.deepEqual(empty, { minX: 0, minY: 0, maxX: 0, maxY: 0 });
  assert.deepEqual(graphBounds({ nodes: [{ x: Infinity, y: 2 }] }), empty);
  const view = fitWorkflowViewport(empty, 240, 140, 12);
  assert.deepEqual(view, { scale: 1, x: 120, y: 70 });
  assert.ok(Object.values(fitWorkflowViewport(empty, NaN, -1, Infinity)).every(Number.isFinite));
});

test('bounds include the modal node footprint at negative and large coordinates', () => {
  assert.deepEqual(
    graphBounds({
      nodes: [
        { x: -200, y: -50 },
        { x: 10000, y: 5000 },
      ],
    }),
    { minX: -264, minY: -78.5, maxX: 10064, maxY: 5028.5 },
  );
});

test('fit centers large graphs, respects padding when possible, and clamps scale', () => {
  const bounds = graphBounds({
    nodes: [
      { x: -200, y: -50 },
      { x: 10000, y: 5000 },
    ],
  });
  const view = fitWorkflowViewport(bounds, 240, 140, 12);
  assert.equal(view.scale, 0.35);
  assert.ok(Number.isFinite(view.x) && Number.isFinite(view.y));
  const small = fitWorkflowViewport(graphBounds({ nodes: [{ x: 10, y: 10 }] }), 500, 300, 20);
  assert.equal(small.scale, 3);
  const transformedCenter = { x: 10 * small.scale + small.x, y: 10 * small.scale + small.y };
  assert.deepEqual(transformedCenter, { x: 250, y: 150 });
  const padded = fitWorkflowViewport(graphBounds({ nodes: [{ x: 0, y: 0 }] }), 200, 120, 20);
  assert.equal(padded.scale, 1.25);
  assert.equal(-64 * padded.scale + padded.x, 20);
  assert.equal(64 * padded.scale + padded.x, 180);
});

test('zoom keeps the world point under the pointer fixed and clamps scale', () => {
  const bounds = graphBounds({ nodes: [{ x: 50, y: 40 }] });
  const start = { scale: 1, x: 20, y: 30 };
  const anchor = { x: 100, y: 90 };
  const next = zoomWorkflowViewport(start, 2, anchor, bounds);
  assert.deepEqual(next, { scale: 2, x: -60, y: -30 });
  assert.equal((anchor.x - next.x) / next.scale, (anchor.x - start.x) / start.scale);
  assert.equal((anchor.y - next.y) / next.scale, (anchor.y - start.y) / start.scale);
  assert.equal(zoomWorkflowViewport(start, 100, anchor, bounds).scale, 3);
  assert.equal(zoomWorkflowViewport(start, 0.01, anchor, bounds).scale, 0.35);
  assert.deepEqual(zoomWorkflowViewport(start, NaN, anchor, bounds), start);
});
