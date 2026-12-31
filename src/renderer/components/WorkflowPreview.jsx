import { WorkflowRun } from './WorkflowRun.jsx';
import { useWorkflowManager } from '../hooks/useWorkflowManager.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Minus, Plus, Scan, Workflow, List, ArrowUpRight, CircleCheck, Circle, Diamond, Hand } from 'lucide-react';
import { fitWorkflowViewport, graphBounds, zoomWorkflowViewport } from '../lib/workflowViewport.js';
import { workflowPreviewModel } from '../lib/workflowPreview.js';

const MAP_HEIGHT = 164;
const PADDING = 14;
const phaseLabels = {
  authoring: 'Authoring',
  ready: 'Starting',
  running: 'Running',
  review: 'Awaiting review',
  interrupted: 'Interrupted',
  failed: 'Failed',
  stopped: 'Stopped',
  completed: 'Completed',
  stopping: 'Stopping',
  'authoring-failed': 'Authoring failed',
};

function edgePath(edge, nodes) {
  const source = nodes.get(edge.from);
  const target = nodes.get(edge.to);
  if (!source || !target) return null;
  const branchOffset = edge.exit === 'true' ? -13 : edge.exit === 'false' ? 13 : 0;
  const x1 = source.x + 64;
  const y1 = source.y + branchOffset;
  const x2 = target.x - 65;
  const y2 = target.y;
  const bend = Math.max(40, Math.abs(x2 - x1) * 0.44, Math.abs(y2 - y1) * 0.28);
  return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
}

function PreviewNode({ node }) {
  const shape =
    node.kind === 'boolean' ? (
      <polygon
        points={`${node.x},${node.y - 29} ${node.x + 64},${node.y} ${node.x},${node.y + 29} ${node.x - 64},${node.y}`}
      />
    ) : node.kind === 'review' ? (
      <circle cx={node.x} cy={node.y} r="29" />
    ) : (
      <rect x={node.x - 64} y={node.y - 28.5} width="128" height="57" rx="9" />
    );
  return (
    <g className={'workflow-preview-node' + (node.visited ? ' visited' : '') + (node.current ? ' current' : '')}>
      <title>{`${node.entry ? 'Entry · ' : ''}${node.kind}: ${node.label}`}</title>
      {shape}
      {node.entry && <circle className="workflow-preview-entry" cx={node.x - 51} cy={node.y - 17} r="3" />}
      <text x={node.x} y={node.y + 4} textAnchor="middle">
        {node.shortLabel}
      </text>
    </g>
  );
}

export function WorkflowPreview({ chatId, version, phase, readOnly }) {
  const [map, setMap] = useState(false);
  const mapRef = useRef(null);
  const drag = useRef(null);
  const [size, setSize] = useState({ width: 256, height: MAP_HEIGHT });
  const [response, setResponse] = useState(null);
  const [retry, setRetry] = useState(0);
  const [viewOverride, setViewOverride] = useState(null);
  const loaded = response?.chatId === chatId && response?.snapshot;
  const error = response?.chatId === chatId ? response?.error : null;
  const manager = useWorkflowManager();
  const id = loaded?.run?.workflowId;
  const onOpen = readOnly || (id && !manager.items.some((item) => item.id === id)) ? undefined : () => manager.open(id);
  const model = useMemo(() => workflowPreviewModel(loaded), [loaded]);
  const bounds = useMemo(() => graphBounds(model), [model]);
  const graphKey = `${chatId}:${JSON.stringify(loaded?.graph ?? null)}`;
  const viewKey = `${graphKey}:${size.width}:${size.height}`;
  const fitView = fitWorkflowViewport(bounds, size.width, size.height, PADDING);
  const viewport = viewOverride?.key === viewKey ? viewOverride.viewport : fitView;
  const setViewport = (next) =>
    setViewOverride((old) => {
      const current = old?.key === viewKey ? old.viewport : fitView;
      return { key: viewKey, viewport: typeof next === 'function' ? next(current) : next };
    });
  const nodeMap = useMemo(() => new Map(model.nodes.map((node) => [node.id, node])), [model.nodes]);

  useEffect(() => {
    let active = true;
    window.golem.workflow.get(chatId).then(
      (snapshot) => {
        if (active)
          setResponse((old) =>
            old?.chatId === chatId && old.snapshot?.version > snapshot.version ? old : { chatId, snapshot },
          );
      },
      (failure) => {
        if (active) setResponse({ chatId, error: failure?.message || 'Could not load workflow.' });
      },
    );
    return () => {
      active = false;
    };
  }, [chatId, version, retry]);

  useEffect(() => {
    const element = mapRef.current;
    if (!element) return undefined;
    const measure = () => setSize({ width: element.clientWidth || 256, height: element.clientHeight || MAP_HEIGHT });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const fit = () => setViewOverride({ key: viewKey, viewport: fitView });
  const zoom = (factor, anchor = { x: size.width / 2, y: size.height / 2 }) =>
    setViewport((current) => zoomWorkflowViewport(current, factor, anchor, bounds));

  return (
    <section className="workflow-preview" aria-label="Workflow preview">
      <div className="workflow-preview-toolbar">
        <button
          type="button"
          className="workflow-preview-open"
          disabled={!onOpen}
          onClick={onOpen}
          aria-label="Open workflow"
        >
          <Workflow size={14} /> Workflow {onOpen && <ArrowUpRight size={13} />}
        </button>
        {phaseLabels[model.phase ?? phase] && (
          <span className="workflow-preview-phase">{phaseLabels[model.phase ?? phase]}</span>
        )}
        {!!model.nodes.length && (
          <button
            type="button"
            className="workflow-preview-toggle"
            aria-label={map ? 'Show workflow steps' : 'Show workflow map'}
            title={map ? 'Steps' : 'Map'}
            onClick={() => setMap(!map)}
          >
            {map ? <List size={15} /> : <Workflow size={15} />}
          </button>
        )}
      </div>
      <WorkflowRun chatId={chatId} snapshot={loaded} readOnly={readOnly} refresh={() => setRetry((v) => v + 1)} />
      {map && !!model.nodes.length && (
        <div className="workflow-preview-controls" aria-label="Map controls">
          <button
            type="button"
            aria-label="Zoom out workflow map"
            title="Zoom out"
            disabled={!model.nodes.length}
            onClick={() => zoom(1 / 1.25)}
          >
            <Minus size={13} />
          </button>
          <button
            type="button"
            aria-label="Zoom in workflow map"
            title="Zoom in"
            disabled={!model.nodes.length}
            onClick={() => zoom(1.25)}
          >
            <Plus size={13} />
          </button>
          <button type="button" aria-label="Fit workflow map" title="Fit" disabled={!model.nodes.length} onClick={fit}>
            <Scan size={13} />
          </button>
        </div>
      )}
      <div className={map && model.nodes.length ? 'workflow-preview-map' : 'workflow-step-list'} ref={mapRef}>
        {error ? (
          <div className="workflow-preview-message" role="alert">
            <span>{error}</span>
            <button type="button" onClick={() => setRetry((value) => value + 1)}>
              Retry
            </button>
          </div>
        ) : !loaded ? (
          <p className="workflow-preview-message" role="status">
            Loading workflow…
          </p>
        ) : !model.nodes.length ? (
          <p className="workflow-preview-message">No workflow run yet</p>
        ) : !map ? (
          <ul>
            {model.nodes.map((node) => {
              const current = node.current && !['completed', 'stopped'].includes(model.phase);
              const Icon = current
                ? Circle
                : node.visited
                  ? CircleCheck
                  : node.kind === 'boolean'
                    ? Diamond
                    : node.kind === 'review'
                      ? Hand
                      : Circle;
              return (
                <li key={node.id} aria-current={current ? 'step' : undefined} className={node.visited ? 'visited' : ''}>
                  <Icon size={13} aria-hidden="true" />
                  <span>{node.label}</span>
                </li>
              );
            })}
          </ul>
        ) : (
          <svg
            className="workflow-preview-svg"
            width="100%"
            height="100%"
            viewBox={`0 0 ${size.width} ${size.height}`}
            role="img"
            aria-label={`Workflow map with ${model.nodes.length} nodes. Use plus, minus, or Fit; drag to pan.`}
            tabIndex={0}
            onWheel={(event) => {
              event.preventDefault();
              const rect = event.currentTarget.getBoundingClientRect();
              zoom(event.deltaY < 0 ? 1.15 : 1 / 1.15, { x: event.clientX - rect.left, y: event.clientY - rect.top });
            }}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, viewport };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              if (drag.current?.id !== event.pointerId) return;
              const { x, y, viewport: origin } = drag.current;
              setViewport({ ...origin, x: origin.x + event.clientX - x, y: origin.y + event.clientY - y });
            }}
            onPointerUp={(event) => {
              if (drag.current?.id === event.pointerId) drag.current = null;
            }}
            onPointerCancel={() => {
              drag.current = null;
            }}
            onKeyDown={(event) => {
              const move = { ArrowLeft: [20, 0], ArrowRight: [-20, 0], ArrowUp: [0, 20], ArrowDown: [0, -20] }[
                event.key
              ];
              if (move) setViewport((current) => ({ ...current, x: current.x + move[0], y: current.y + move[1] }));
              else if (event.key === '+' || event.key === '=') zoom(1.25);
              else if (event.key === '-') zoom(1 / 1.25);
              else if (event.key === 'Home') fit();
              else return;
              event.preventDefault();
              event.stopPropagation();
            }}
          >
            <defs>
              <marker
                id="workflow-preview-arrow"
                viewBox="0 0 8 8"
                refX="8"
                refY="4"
                markerWidth="7"
                markerHeight="7"
                orient="auto"
              >
                <path d="M 0 0 L 8 4 L 0 8 Z" fill="#898989" />
              </marker>
            </defs>
            <g transform={`translate(${viewport.x} ${viewport.y}) scale(${viewport.scale})`}>
              {model.edges.map((edge) => {
                const path = edgePath(edge, nodeMap);
                return (
                  path && (
                    <g key={`${edge.from}:${edge.exit}`}>
                      <path
                        className={'workflow-preview-edge' + (edge.visited ? ' visited' : '')}
                        d={path}
                        markerEnd="url(#workflow-preview-arrow)"
                      />
                      {edge.exit !== 'next' && (
                        <text
                          className="workflow-preview-exit"
                          x={nodeMap.get(edge.from).x + 78}
                          y={nodeMap.get(edge.from).y + (edge.exit === 'true' ? -17 : 21)}
                        >
                          {edge.exit === 'true' ? 'T' : 'F'}
                        </text>
                      )}
                    </g>
                  )
                );
              })}
              {model.nodes.map((node) => (
                <PreviewNode key={node.id} node={node} />
              ))}
            </g>
          </svg>
        )}
      </div>
    </section>
  );
}
