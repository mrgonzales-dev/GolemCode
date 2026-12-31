import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  graphBounds,
  fitWorkflowViewport,
  zoomWorkflowViewport,
  centerWorkflowViewport,
  worldToScreen,
  screenToWorld,
  WORKFLOW_EDITOR_MIN_SCALE,
} from '../src/renderer/lib/workflowViewport.js';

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

test('centered 800×600 viewport maps the signed quadrants around the origin', () => {
  const view = centerWorkflowViewport({ x: 0, y: 0, scale: 1 }, 800, 600);
  assert.deepEqual(view, { x: 400, y: 300, scale: 1 });
  assert.deepEqual(worldToScreen({ x: 0, y: 0 }, view), { x: 400, y: 300 });
  assert.deepEqual(worldToScreen({ x: -160, y: -100 }, view), { x: 240, y: 200 });
  assert.deepEqual(worldToScreen({ x: 160, y: -100 }, view), { x: 560, y: 200 });
  assert.deepEqual(worldToScreen({ x: -160, y: 100 }, view), { x: 240, y: 400 });
  assert.deepEqual(worldToScreen({ x: 160, y: 100 }, view), { x: 560, y: 400 });
  for (const scale of [0.5, 1, 2]) {
    const scaled = centerWorkflowViewport({ x: 0, y: 0, scale }, 800, 600);
    for (const point of [
      { x: -160, y: -100 },
      { x: 160, y: -100 },
      { x: -160, y: 100 },
      { x: 160, y: 100 },
    ]) {
      assert.deepEqual(screenToWorld(worldToScreen(point, scaled), scaled), point);
    }
  }
});

test('zoom at the center anchor preserves the centered world point at 50% and 200%', () => {
  const start = centerWorkflowViewport({ x: 0, y: 0, scale: 1 }, 800, 600);
  const anchor = { x: 400, y: 300 };
  for (const [factor, scale] of [
    [0.5, 0.5],
    [2, 2],
  ]) {
    const next = zoomWorkflowViewport(start, factor, anchor, undefined, 0.02, 2);
    assert.equal(next.scale, scale);
    assert.equal(next.x, 400);
    assert.equal(next.y, 300);
    assert.deepEqual(screenToWorld(anchor, next), { x: 0, y: 0 });
  }
});

test('zero-size mount viewports remain finite and preserve the camera origin', () => {
  const camera = { x: 120, y: -80, scale: 1 };
  const centered = centerWorkflowViewport(camera, 0, 0);
  assert.deepEqual(centered, { x: -120, y: 80, scale: 1 });
  assert.deepEqual(screenToWorld({ x: 0, y: 0 }, centered), { x: 120, y: -80 });
  const fitted = fitWorkflowViewport(graphBounds({ nodes: [{ x: -10000, y: 10000 }] }), 0, 0, 24, 0.02, 1);
  assert.ok(Object.values(fitted).every(Number.isFinite));
  assert.equal(fitted.scale, 0.02);
});

test('fit centers mixed-sign bounds and keeps every node inside the viewport', () => {
  const graph = {
    nodes: [
      { x: -160, y: -100 },
      { x: 160, y: 100 },
    ],
  };
  const view = fitWorkflowViewport(graphBounds(graph), 800, 600, 24, 0.02, 1);
  assert.equal(view.x, 400);
  assert.equal(view.y, 300);
  for (const node of graph.nodes) {
    const screen = worldToScreen(node, view);
    assert.ok(screen.x >= 24 && screen.x <= 776);
    assert.ok(screen.y >= 24 && screen.y <= 576);
  }
});

test('fit centers a legacy positive-only graph entry without changing coordinates', () => {
  const graph = {
    nodes: [
      { x: 120, y: 80 },
      { x: 340, y: 220 },
    ],
  };
  const entry = graph.nodes[0];
  const camera = { x: entry.x, y: entry.y, scale: 1 };
  const centered = centerWorkflowViewport(camera, 800, 600);
  assert.deepEqual(worldToScreen(entry, centered), { x: 400, y: 300 });
  const view = fitWorkflowViewport(graphBounds(graph), 800, 600, 24, 0.02, 1);
  const bounds = graphBounds(graph);
  const center = { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 };
  assert.deepEqual(worldToScreen(center, view), { x: 400, y: 300 });
  assert.deepEqual(graph.nodes, [
    { x: 120, y: 80 },
    { x: 340, y: 220 },
  ]);
});

test('editor fit and zoom honor their tighter maximum scale', () => {
  const bounds = graphBounds({ nodes: [{ x: 0, y: 0 }] });
  assert.equal(fitWorkflowViewport(bounds, 800, 600, 24, WORKFLOW_EDITOR_MIN_SCALE, 1).scale, 1);
  const start = { scale: 1, x: 400, y: 300 };
  assert.equal(zoomWorkflowViewport(start, 100, { x: 400, y: 300 }, bounds, WORKFLOW_EDITOR_MIN_SCALE, 2).scale, 2);
});

test('editor fit frames legal ±10,000 bounds in a minimum desktop canvas', () => {
  const bounds = graphBounds({
    nodes: [
      { x: -10000, y: -10000 },
      { x: 10000, y: 10000 },
    ],
  });
  const view = fitWorkflowViewport(bounds, 360, 300, 24, WORKFLOW_EDITOR_MIN_SCALE, 1);
  for (const point of [
    { x: bounds.minX, y: bounds.minY },
    { x: bounds.maxX, y: bounds.minY },
    { x: bounds.minX, y: bounds.maxY },
    { x: bounds.maxX, y: bounds.maxY },
  ]) {
    const screen = worldToScreen(point, view);
    assert.ok(screen.x >= 24 - 0.001 && screen.x <= 336 + 0.001, JSON.stringify({ point, screen, view }));
    assert.ok(screen.y >= 24 - 0.001 && screen.y <= 276 + 0.001, JSON.stringify({ point, screen, view }));
  }
});
