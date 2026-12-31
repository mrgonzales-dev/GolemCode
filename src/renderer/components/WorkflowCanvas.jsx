import {
  centerWorkflowViewport,
  screenToWorld,
  worldToScreen,
  graphBounds,
  fitWorkflowViewport,
  zoomWorkflowViewport,
  WORKFLOW_EDITOR_MIN_SCALE,
  WORKFLOW_EDITOR_MAX_SCALE,
} from '../lib/workflowViewport.js';
import { WorkflowConfirmDialog } from './WorkflowConfirmDialog.jsx';
import { WorkflowInspector } from './WorkflowInspector.jsx';
import { useWorkflowManager } from '../hooks/useWorkflowManager.js';
import { PanelLeft, Copy } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import {
  GitBranch,
  Hand,
  ListTree,
  SquareTerminal,
  ArrowRight,
  Minus,
  Plus,
  Scan,
  Trash2,
  Workflow as WorkflowIcon,
} from 'lucide-react';
import '../styles/workflow.css';

const kinds = { process: 'Process', boolean: 'Boolean', review: 'Human Review' };
const icons = { process: SquareTerminal, boolean: GitBranch, review: Hand };
function StepIcon({ kind }) {
  const Icon = icons[kind];
  return <Icon size={16} strokeWidth={1.7} aria-hidden="true" />;
}

function WorkflowEdges({ graph, selected, path }) {
  const marker = useId().replace(/:/g, '');
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  return (
    <svg className="workflow-wires" aria-hidden="true">
      <defs>
        <marker
          id={marker}
          viewBox="0 0 8 8"
          refX="8"
          refY="4"
          markerWidth="8"
          markerHeight="8"
          markerUnits="userSpaceOnUse"
          orient="auto"
        >
          <path d="M 0 0 L 8 4 L 0 8 L 2 4 Z" fill="context-stroke" />
        </marker>
      </defs>
      {graph.edges.map(({ from, to, exit }) => {
        const source = nodes.get(from);
        const target = nodes.get(to);
        if (!source || !target) return null;
        const branchOffset = exit === 'true' ? -13 : exit === 'false' ? 13 : 0;
        const x1 = source.x + 64;
        const y1 = source.y + branchOffset;
        const x2 = target.x - 65;
        const y2 = target.y;
        const bend = Math.max(40, Math.abs(x2 - x1) * 0.44, Math.abs(y2 - y1) * 0.28);
        const labelX = (x1 + x2) / 2;
        const labelY = (y1 + y2) / 2;
        const active = path.includes(from) && path[path.indexOf(from) + 1] === to;
        return (
          <g key={from + ':' + exit} className={'workflow-wire' + (active || selected === from ? ' highlighted' : '')}>
            <path
              d={`M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`}
              markerEnd={`url(#${marker})`}
            />
            {exit !== 'next' && (
              <g transform={`translate(${labelX} ${labelY})`}>
                <rect x="-19" y="-15" width="38" height="17" rx="6" />
                <text y="-3" textAnchor="middle">
                  {exit === 'true' ? 'True' : 'False'}
                </text>
              </g>
            )}
          </g>
        );
      })}
    </svg>
  );
}

export function WorkflowCanvas({ panel, setPanel, view, onView, library }) {
  const { doc, patch, persist, saving, requestRemoval } = useWorkflowManager();
  const graph = doc.graph;
  const editable = !saving;
  const edit = (next) => patch({ graph: next });
  const details = panel === 'details';

  const viewport = useRef(null);
  const entry = graph.nodes.find((item) => item.id === graph.entryId) ?? graph.nodes[0];
  const [camera, setCamera] = useState(() => view?.camera ?? { x: entry?.x ?? 0, y: entry?.y ?? 0, scale: 1 });
  const [size, setSize] = useState({ width: 0, height: 0 });
  const zoom = camera.scale;
  const transform = centerWorkflowViewport(camera, size.width, size.height);
  const [confirmation, setConfirmation] = useState(null);
  const pan = useRef(null);
  const drag = useRef(null);
  const [selected, setSelected] = useState(view?.selected ?? null);
  const [linking, setLinking] = useState(null);
  const node = graph.nodes.find((item) => item.id === selected);
  useEffect(() => {
    const element = viewport.current;
    const observer = new ResizeObserver(
      ([
        {
          contentRect: { width, height },
        },
      ]) => setSize({ width, height }),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    onView({ camera, selected });
  }, [camera, selected, onView]);
  const pointAt = (event) => {
    const { left, top } = viewport.current.getBoundingClientRect();
    return { x: event.clientX - left, y: event.clientY - top };
  };
  const centerOn = ({ x, y }) => setCamera((current) => ({ ...current, x, y }));
  const reveal = (point) => {
    const { x, y } = worldToScreen(point, transform);
    if (x < 70 * zoom || x > size.width - 70 * zoom || y < 32 * zoom || y > size.height - 32 * zoom) {
      centerOn(point);
    }
  };
  const updateNode = (id, patch) =>
    edit({
      ...graph,
      nodes: graph.nodes.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    });

  function add(kind) {
    const id = crypto.randomUUID();
    const y = entry?.y ?? 0;
    let x = entry ? entry.x + 184 : 0;
    while (graph.nodes.some((item) => Math.abs(item.x - x) < 148 && Math.abs(item.y - y) < 72)) x += 184;
    if (x > 10000) {
      x = -10000;
      while (graph.nodes.some((item) => Math.abs(item.x - x) < 148 && Math.abs(item.y - y) < 72)) x += 184;
    }
    setLinking(null);
    edit({
      ...graph,
      entryId: graph.entryId || id,
      nodes: [...graph.nodes, { id, kind, label: kinds[kind], instruction: '', x, y }],
    });
    setSelected(id);
    if (entry) reveal({ x, y });
    else centerOn({ x, y });
  }

  function connect(exit, to) {
    const edges = graph.edges.filter((edge) => edge.from !== selected || edge.exit !== exit);
    if (to) edges.push({ from: selected, to, exit });
    edit({ ...graph, edges });
  }

  function remove() {
    const nodes = graph.nodes.filter(({ id }) => id !== selected);
    edit({
      ...graph,
      nodes,
      entryId: graph.entryId === selected ? (nodes[0]?.id ?? '') : graph.entryId,
      edges: graph.edges.filter(({ from, to }) => from !== selected && to !== selected),
    });
    setLinking(null);
    setSelected(null);
  }

  const midpoint = { x: size.width / 2, y: size.height / 2 };
  function applyTransform(next) {
    setCamera({ ...screenToWorld(midpoint, next), scale: next.scale });
  }
  function changeZoom(next, anchor = midpoint) {
    applyTransform(
      zoomWorkflowViewport(
        transform,
        next / zoom,
        anchor,
        undefined,
        WORKFLOW_EDITOR_MIN_SCALE,
        WORKFLOW_EDITOR_MAX_SCALE,
      ),
    );
  }
  function fitGraph() {
    applyTransform(fitWorkflowViewport(graphBounds(graph), size.width, size.height, 24, WORKFLOW_EDITOR_MIN_SCALE, 1));
  }

  return (
    <section className="workflow-dialog" aria-label="Workflow editor">
      <header>
        <button type="button" aria-label="Toggle workflow library" onClick={library}>
          <PanelLeft size={16} />
        </button>
        <input
          className="wm-name"
          aria-label="Workflow name"
          placeholder="Untitled workflow"
          value={doc.name}
          disabled={saving}
          onChange={(e) => patch({ name: e.target.value })}
        />
        <button type="button" aria-pressed={details} onClick={() => setPanel(details ? null : 'details')}>
          Details
        </button>
        {doc.id && (
          <button
            type="button"
            title="Duplicate"
            aria-label="Duplicate workflow"
            disabled={saving}
            onClick={() => persist('copy')}
          >
            <Copy size={15} />
          </button>
        )}
        {doc.id && (
          <button
            type="button"
            title="Delete"
            aria-label="Delete workflow"
            disabled={saving}
            onClick={() => requestRemoval(doc)}
          >
            <Trash2 size={15} />
          </button>
        )}
        {doc.dirty && (
          <button disabled={saving} onClick={() => (doc.id ? setConfirmation('discard') : requestRemoval(doc))}>
            Discard
          </button>
        )}
        <button className="workflow-save" disabled={!doc.dirty || saving} onClick={() => persist('save')}>
          {saving ? 'Saving…' : doc.dirty ? 'Save' : 'Saved'}
        </button>
      </header>
      <div className="workflow-body" data-details={details}>
        <div className="workflow-flow">
          <div className="workflow-palette">
            {Object.entries(kinds).map(([kind, label]) => (
              <button type="button" key={kind} disabled={!editable} onClick={() => add(kind)}>
                <StepIcon kind={kind} />
                {label}
                <Plus size={12} className="workflow-add" aria-hidden="true" />
              </button>
            ))}
          </div>
          {linking && editable && (
            <div className="workflow-link-hint" role="status">
              <ArrowRight size={13} aria-hidden="true" /> Connect{' '}
              {graph.nodes.find((step) => step.id === linking.from)?.label}{' '}
              {linking.exit !== 'next' && '· ' + linking.exit} to another step.
              <button type="button" onClick={() => setLinking(null)}>
                Cancel
              </button>
            </div>
          )}
          <div
            className="workflow-scroll"
            style={{
              '--grid-size': `${20 * zoom}px`,
              '--grid-x': `${transform.x}px`,
              '--grid-y': `${transform.y}px`,
            }}
            onWheel={(event) => {
              if (event.deltaY)
                changeZoom(
                  Math.min(
                    WORKFLOW_EDITOR_MAX_SCALE,
                    Math.max(WORKFLOW_EDITOR_MIN_SCALE, zoom * Math.exp(-event.deltaY / 450)),
                  ),
                  pointAt(event),
                );
            }}
            ref={viewport}
            onPointerDown={(event) => {
              if (event.button !== 0 || event.target.closest('button')) return;
              const view = event.currentTarget;
              pan.current = { point: pointAt(event), camera, moved: false };
              view.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              const view = event.currentTarget;
              if (!pan.current || !view.hasPointerCapture(event.pointerId)) return;
              const { point, camera: start } = pan.current;
              const current = pointAt(event);
              const dx = current.x - point.x;
              const dy = current.y - point.y;
              if (Math.abs(dx) + Math.abs(dy) > 2) pan.current.moved = true;
              if (pan.current.moved)
                setCamera({ ...start, x: start.x - dx / start.scale, y: start.y - dy / start.scale });
            }}
            onPointerCancel={() => {
              pan.current = null;
            }}
            onClick={(event) => {
              const moved = pan.current?.moved;
              pan.current = null;
              if (!moved && !event.target.closest('button')) {
                setLinking(null);
                setSelected(null);
              }
            }}
          >
            {!graph.nodes.length && (
              <div className="workflow-canvas-empty">
                <WorkflowIcon size={32} aria-hidden="true" />
                <strong>Start your workflow</strong>
                {editable && (
                  <button type="button" onClick={() => add('process')}>
                    <Plus size={14} /> Add first process
                  </button>
                )}
              </div>
            )}
            <div
              className="workflow-canvas"
              style={{ transform: `translate(${transform.x}px, ${transform.y}px) scale(${zoom})` }}
            >
              <div className="workflow-axis horizontal" aria-hidden="true" />
              <div className="workflow-axis vertical" aria-hidden="true" />
              <WorkflowEdges graph={graph} selected={selected} path={[]} />

              {graph.nodes.map((item) => (
                <div
                  key={item.id}
                  className="workflow-node-position"
                  style={{ transform: `translate3d(${item.x}px, ${item.y}px, 0)` }}
                >
                  <button
                    type="button"
                    key={item.id}
                    className="workflow-node"
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        setSelected(item.id);
                        setPanel('details');
                      }
                    }}
                    title={item.label}
                    aria-label={kinds[item.kind] + ': ' + item.label}
                    aria-pressed={item.id === selected}
                    onDoubleClick={() => setPanel('details')}
                    onClick={() => {
                      if (linking && editable && linking.from !== item.id) {
                        const edges = graph.edges.filter(
                          ({ from, exit }) => from !== linking.from || exit !== linking.exit,
                        );
                        edit({ ...graph, edges: [...edges, { ...linking, to: item.id }] });
                        setLinking(null);
                      }
                      setSelected(item.id);
                    }}
                    onFocus={() => {
                      if (drag.current?.id !== item.id) reveal(item);
                    }}
                    onPointerDown={(event) => {
                      if (!editable || linking || event.button !== 0) return;
                      setSelected(item.id);
                      const point = screenToWorld(pointAt(event), transform);
                      drag.current = {
                        id: item.id,
                        x: point.x - item.x,
                        y: point.y - item.y,
                      };
                      event.currentTarget.setPointerCapture(event.pointerId);
                    }}
                    onPointerMove={(event) => {
                      const origin = drag.current;
                      if (!editable || origin?.id !== item.id) return;
                      const point = screenToWorld(pointAt(event), transform);
                      const next = {
                        x: Math.min(10000, Math.max(-10000, Math.round(point.x - origin.x))),
                        y: Math.min(10000, Math.max(-10000, Math.round(point.y - origin.y))),
                      };
                      if (next.x !== item.x || next.y !== item.y) updateNode(item.id, next);
                    }}
                    onLostPointerCapture={() => {
                      drag.current = null;
                    }}
                  >
                    <StepIcon kind={item.kind} />
                    <span className="workflow-node-copy">
                      <span className="workflow-node-label">{item.label}</span>
                      <span className="workflow-node-kind">
                        {graph.entryId === item.id ? 'Entry · ' : ''}
                        {kinds[item.kind]}
                      </span>
                    </span>
                  </button>
                  {editable &&
                    (item.kind === 'boolean' ? ['true', 'false'] : ['next']).map((exit) => (
                      <button
                        type="button"
                        key={exit}
                        className={'workflow-port ' + exit}
                        title={'Connect ' + item.label + ' · ' + exit}
                        aria-label={'Connect ' + item.label + ' · ' + exit}
                        aria-pressed={linking?.from === item.id && linking?.exit === exit}
                        onClick={() => {
                          setSelected(item.id);
                          setLinking(
                            linking?.from === item.id && linking?.exit === exit ? null : { from: item.id, exit },
                          );
                        }}
                      />
                    ))}
                </div>
              ))}
            </div>
          </div>
        </div>
        {!node && (
          <aside className="workflow-guide">
            <strong>
              <ListTree size={16} /> Steps <small>{graph.nodes.length}</small>
            </strong>
            {graph.nodes.map((step) => (
              <button
                type="button"
                key={step.id}
                onClick={() => {
                  setSelected(step.id);
                  centerOn(step);
                }}
              >
                <StepIcon kind={step.kind} />
                <span>{step.label || kinds[step.kind]}</span>
                {step.id === graph.entryId && <small>Entry</small>}
              </button>
            ))}
            {editable && (
              <p>
                {graph.nodes.length
                  ? 'Select a step to edit it. Click its output dot, then another step to connect them.'
                  : 'Add a step to begin.'}
              </p>
            )}
          </aside>
        )}
        {node && (
          <WorkflowInspector
            node={node}
            graph={graph}
            editable={editable}
            updateNode={updateNode}
            connect={connect}
            edit={edit}
            heading={
              <>
                <StepIcon kind={node.kind} />
                {kinds[node.kind]}
              </>
            }
            onBack={() => {
              setSelected(null);
              setLinking(null);
            }}
            onRemove={() => setConfirmation('remove')}
          />
        )}
      </div>
      <footer>
        <div className="workflow-zoom">
          <button
            type="button"
            aria-label="Zoom out"
            disabled={!graph.nodes.length || zoom <= WORKFLOW_EDITOR_MIN_SCALE}
            onClick={() => changeZoom(Math.max(WORKFLOW_EDITOR_MIN_SCALE, zoom / 1.2))}
          >
            <Minus size={14} />
          </button>
          <button type="button" title="Reset zoom" onClick={() => changeZoom(1)}>
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            aria-label="Zoom in"
            disabled={!graph.nodes.length || zoom >= WORKFLOW_EDITOR_MAX_SCALE}
            onClick={() => changeZoom(Math.min(WORKFLOW_EDITOR_MAX_SCALE, zoom * 1.2))}
          >
            <Plus size={14} />
          </button>
          <button
            type="button"
            title="Fit workflow"
            aria-label="Fit workflow"
            disabled={!graph.nodes.length}
            onClick={fitGraph}
          >
            <Scan size={15} />
          </button>
        </div>
        <span className="workflow-save-state">{graph.nodes.length} steps</span>
      </footer>
      {confirmation && (
        <WorkflowConfirmDialog
          {...(confirmation === 'remove'
            ? {
                title: 'Remove step?',
                description: 'This also removes all connections to and from this step.',
                confirmLabel: 'Remove step',
              }
            : {
                title: 'Discard workflow draft?',
                description: 'Your unsaved changes will be lost. The last saved version will be restored.',
                confirmLabel: 'Discard draft',
              })}
          onCancel={() => setConfirmation(null)}
          onConfirm={async () => {
            if (confirmation === 'remove') remove();
            else await persist('discard');
            setConfirmation(null);
          }}
        />
      )}
    </section>
  );
}
