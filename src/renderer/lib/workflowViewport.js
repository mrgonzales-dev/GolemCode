const NODE_HALF_WIDTH = 64;
const NODE_HALF_HEIGHT = 28.5;
const MIN_SCALE = 0.35;
const MAX_SCALE = 3;
export const WORKFLOW_EDITOR_MIN_SCALE = 0.01;
export const WORKFLOW_EDITOR_MAX_SCALE = 2;

const finite = (value, fallback = 0) => (Number.isFinite(value) ? value : fallback);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function graphBounds(graph) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const valid = nodes.filter((node) => Number.isFinite(node?.x) && Number.isFinite(node?.y));
  if (!valid.length) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  return {
    minX: Math.min(...valid.map(({ x }) => x - NODE_HALF_WIDTH)),
    minY: Math.min(...valid.map(({ y }) => y - NODE_HALF_HEIGHT)),
    maxX: Math.max(...valid.map(({ x }) => x + NODE_HALF_WIDTH)),
    maxY: Math.max(...valid.map(({ y }) => y + NODE_HALF_HEIGHT)),
  };
}

export function fitWorkflowViewport(bounds, width, height, padding = 0, minScale = MIN_SCALE, maxScale = MAX_SCALE) {
  const viewWidth = Math.max(0, finite(width));
  const viewHeight = Math.max(0, finite(height));
  const margin = Math.max(0, finite(padding));
  const minX = finite(bounds?.minX);
  const minY = finite(bounds?.minY);
  const maxX = finite(bounds?.maxX);
  const maxY = finite(bounds?.maxY);
  const graphWidth = Math.max(0, maxX - minX);
  const graphHeight = Math.max(0, maxY - minY);
  const empty = graphWidth === 0 && graphHeight === 0;
  const availableWidth = Math.max(0, viewWidth - margin * 2);
  const availableHeight = Math.max(0, viewHeight - margin * 2);
  const rawScale = empty
    ? 1
    : Math.min(
        graphWidth ? availableWidth / graphWidth : MAX_SCALE,
        graphHeight ? availableHeight / graphHeight : MAX_SCALE,
      );
  const scale = clamp(finite(rawScale, 1), minScale, maxScale);
  return {
    scale,
    x: finite(viewWidth / 2 - ((minX + maxX) / 2) * scale),
    y: finite(viewHeight / 2 - ((minY + maxY) / 2) * scale),
  };
}

export function zoomWorkflowViewport(viewport, factor, anchor, bounds, minScale = MIN_SCALE, maxScale = MAX_SCALE) {
  if (
    !Number.isFinite(factor) ||
    factor <= 0 ||
    !Number.isFinite(viewport?.scale) ||
    viewport.scale <= 0 ||
    !Number.isFinite(viewport?.x) ||
    !Number.isFinite(viewport?.y) ||
    !Number.isFinite(anchor?.x) ||
    !Number.isFinite(anchor?.y) ||
    !Object.values(bounds ?? {}).every(Number.isFinite)
  )
    return viewport;
  const scale = clamp(viewport.scale * factor, minScale, maxScale);
  const ratio = scale / viewport.scale;
  return {
    scale,
    x: finite(anchor.x - (anchor.x - viewport.x) * ratio),
    y: finite(anchor.y - (anchor.y - viewport.y) * ratio),
  };
}

export function centerWorkflowViewport({ x, y, scale }, width, height) {
  return { x: width / 2 - x * scale, y: height / 2 - y * scale, scale };
}

export function screenToWorld(point, view) {
  return { x: (point.x - view.x) / view.scale, y: (point.y - view.y) / view.scale };
}

export function worldToScreen(point, view) {
  return { x: point.x * view.scale + view.x, y: point.y * view.scale + view.y };
}
