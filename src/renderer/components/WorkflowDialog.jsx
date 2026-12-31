import { useEffect, useId, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CircleAlert,
  Flag,
  GitBranch,
  Hand,
  ListTree,
  RotateCcw,
  Save,
  Square,
  SquareTerminal,
  ArrowRight,
  Minus,
  Plus,
  Scan,
  Trash2,
  Workflow as WorkflowIcon,
  X,
} from 'lucide-react';
import '../styles/workflow.css';

const api = window.golem;
const emptyGraph = { entryId: '', nodes: [], edges: [] };
const kinds = { process: 'Process', boolean: 'Boolean', review: 'Human Review' };
const icons = { process: SquareTerminal, boolean: GitBranch, review: Hand };
const prompts = {
  process: 'Describe the work to perform…',
  boolean: 'What condition should be true or false?',
  review: 'What should the reviewer check?',
};

function StepIcon({ kind }) {
  const Icon = icons[kind];
  return <Icon size={16} strokeWidth={1.7} aria-hidden="true" />;
}

function WorkflowConfirmation({ removing, onCancel, onConfirm }) {
  const ref = useRef(null);
  useEffect(() => {
    const modal = ref.current;
    modal.showModal();
    return () => modal.close();
  }, []);
  return (
    <dialog
      className="workflow-confirm"
      ref={ref}
      aria-label={removing ? 'Remove step' : 'Discard changes'}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}
    >
      <CircleAlert size={22} />
      <h3>{removing ? 'Remove this step?' : 'Discard unsaved changes?'}</h3>
      <p>
        {removing
          ? 'This will also remove all connections to and from this step.'
          : 'Closing the editor will discard your edits since the last save.'}
      </p>
      <div>
        <button type="button" autoFocus onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="workflow-save" onClick={onConfirm}>
          {removing ? 'Remove step' : 'Discard changes'}
        </button>
      </div>
    </dialog>
  );
}

const statuses = {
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

export function WorkflowButton({ chatId, status, iconOnly = false }) {
  const [open, setOpen] = useState(false);
  if (!chatId) return null;
  const label = ['completed', 'stopped'].includes(status?.phase) ? '' : statuses[status?.phase];
  return (
    <>
      <button
        type="button"
        className="workflow-launch"
        onClick={() => setOpen(true)}
        title="Workflow"
        aria-label={label ? 'Workflow · ' + label : 'Workflow'}
      >
        <WorkflowIcon size={14} aria-hidden="true" />
        {!iconOnly && <span className="workflow-launch-title">Workflow</span>}
        {label && <span className="workflow-launch-status">{label}</span>}
      </button>
      {open && <WorkflowDialog key={chatId} chatId={chatId} version={status?.version} onClose={() => setOpen(false)} />}
    </>
  );
}

function WorkflowDialog({ chatId, version, onClose }) {
  const dialog = useRef(null);
  const viewport = useRef(null);
  const [zoom, setZoom] = useState(1);
  const [confirmation, setConfirmation] = useState(null);
  const pan = useRef(null);
  const drag = useRef(null);
  const [remote, setRemote] = useState(null);
  const [draft, setDraft] = useState(null);
  const [selected, setSelected] = useState(null);
  const [linking, setLinking] = useState(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      previous?.focus();
    };
  }, []);

  useEffect(() => {
    let current = true;
    api.workflow
      .get(chatId)
      .then((value) => {
        if (current) setRemote((old) => (!old || old.version <= value.version ? value : old));
      })
      .catch((failure) => {
        if (current) setError(failure.message);
      });
    return () => {
      current = false;
    };
  }, [chatId, version]);

  const savedGraph = remote?.graph ?? emptyGraph;
  const graph = !remote?.locked && draft ? draft.graph : savedGraph;
  const node = graph.nodes.find(({ id }) => id === selected);
  const run = remote?.run;
  const editable = Boolean(remote && !remote.locked && !pending);
  const agentic = (!remote?.locked ? draft?.agentic : undefined) ?? remote?.agentic ?? false;
  const edit = (next, nextAgentic = agentic) => {
    setError('');
    setDraft({ graph: next, agentic: nextAgentic, revision: draft?.revision ?? remote.revision });
  };
  const updateNode = (id, patch) =>
    edit({
      ...graph,
      nodes: graph.nodes.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    });

  async function submit(request, clearDraft = false) {
    setPending(true);
    setError('');
    try {
      const next = await request();
      setRemote((old) => (!old || old.version <= next.version ? next : old));
      if (clearDraft) setDraft(null);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setPending(false);
    }
  }

  function add(kind) {
    const id = crypto.randomUUID();
    let slot = 0;
    let x, y;
    do {
      x = 100 + (slot % 4) * 184;
      y = 85 + Math.floor(slot / 4) * 112;
      slot++;
    } while (graph.nodes.some((item) => Math.abs(item.x - x) < 148 && Math.abs(item.y - y) < 72));
    setLinking(null);
    edit({
      ...graph,
      entryId: graph.entryId || id,
      nodes: [...graph.nodes, { id, kind, label: kinds[kind], instruction: '', x, y }],
    });
    setSelected(id);
    requestAnimationFrame(() =>
      viewport.current
        ?.querySelector('.workflow-node[aria-pressed="true"]')
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
    );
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

  function action(value) {
    void submit(() =>
      api.workflow.action({
        chatId,
        runId: run.id,
        nodeId: run.nodeId,
        version: remote.version,
        action: value,
      }),
    );
  }

  function closeEditor() {
    if (pending) return;
    if (draft) setConfirmation('discard');
    else onClose();
  }

  function changeZoom(next) {
    const view = viewport.current;
    const ratio = next / zoom;
    const left = (view.scrollLeft + view.clientWidth / 2) * ratio - view.clientWidth / 2;
    const top = (view.scrollTop + view.clientHeight / 2) * ratio - view.clientHeight / 2;
    setZoom(next);
    requestAnimationFrame(() => view.scrollTo(left, top));
  }

  function fitGraph() {
    const view = viewport.current;
    const scale = Math.min(1, view.clientWidth / width, view.clientHeight / height);
    setZoom(scale);
    view.scrollTo(0, 0);
  }

  const width = Math.max(1, ...graph.nodes.map(({ x }) => x + 135));
  const height = Math.max(1, ...graph.nodes.map(({ y }) => y + 100));
  return (
    <dialog
      ref={dialog}
      className="workflow-dialog"
      aria-label="Thread workflow"
      onCancel={(event) => {
        event.preventDefault();
        if (linking) setLinking(null);
        else closeEditor();
      }}
    >
      <header>
        <WorkflowIcon size={19} aria-hidden="true" />
        <h2>Workflow</h2>
        <label className="workflow-agentic" title="Allow the agent to author this workflow">
          <input
            type="checkbox"
            role="switch"
            checked={agentic}
            disabled={!editable}
            onChange={(event) => edit(graph, event.target.checked)}
          />
          Agentic
        </label>
        <button type="button" disabled={pending} onClick={closeEditor} aria-label="Close Workflow" autoFocus>
          <X size={18} />
        </button>
      </header>
      {error && (
        <p className="workflow-error" role="alert">
          <CircleAlert size={15} /> {error}
        </p>
      )}
      {run && (
        <p className="workflow-status" aria-live="polite">
          {statuses[run.phase]}
          {run.error && ' · ' + run.error}
        </p>
      )}
      <div className="workflow-body">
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
            ref={viewport}
            onPointerDown={(event) => {
              if (!graph.nodes.length || event.button !== 0 || event.target.closest('button')) return;
              const view = event.currentTarget;
              pan.current = { x: event.clientX + view.scrollLeft, y: event.clientY + view.scrollTop, moved: false };
              view.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              const view = event.currentTarget;
              if (!pan.current || !view.hasPointerCapture(event.pointerId)) return;
              const { x, y } = pan.current;
              if (Math.abs(x - event.clientX - view.scrollLeft) + Math.abs(y - event.clientY - view.scrollTop) > 2)
                pan.current.moved = true;
              view.scrollTo(x - event.clientX, y - event.clientY);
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
                <strong>{remote ? 'Start your workflow' : 'Loading workflow…'}</strong>
                {editable && (
                  <button type="button" onClick={() => add('process')}>
                    <Plus size={14} /> Add first process
                  </button>
                )}
              </div>
            )}
            <div className="workflow-canvas" style={{ width, height, zoom }}>
              <WorkflowEdges graph={graph} selected={selected} path={run?.path ?? []} />

              {graph.nodes.map((item) => (
                <div
                  key={item.id}
                  className="workflow-node-position"
                  style={{ transform: `translate3d(${item.x}px, ${item.y}px, 0)` }}
                >
                  <button
                    type="button"
                    key={item.id}
                    className={
                      'workflow-node' +
                      (run?.nodeId === item.id && remote?.locked ? ' current' : '') +
                      (run?.path?.includes(item.id) ? ' visited' : '')
                    }
                    title={item.label}
                    aria-label={kinds[item.kind] + ': ' + item.label}
                    aria-pressed={item.id === selected}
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
                    onPointerDown={(event) => {
                      if (!editable || linking || event.button !== 0) return;
                      setSelected(item.id);
                      drag.current = {
                        id: item.id,
                        x: event.clientX / zoom - item.x,
                        y: event.clientY / zoom - item.y,
                      };
                      event.currentTarget.setPointerCapture(event.pointerId);
                    }}
                    onPointerMove={(event) => {
                      const origin = drag.current;
                      if (!editable || origin?.id !== item.id) return;
                      if (!event.movementX && !event.movementY) return;
                      updateNode(item.id, {
                        x: Math.min(10000, Math.max(72, Math.round(event.clientX / zoom - origin.x))),
                        y: Math.min(10000, Math.max(45, Math.round(event.clientY / zoom - origin.y))),
                      });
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
        {!node && graph.nodes.length > 0 && (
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
                  requestAnimationFrame(() =>
                    viewport.current
                      ?.querySelector('.workflow-node[aria-pressed="true"]')
                      ?.scrollIntoView({ block: 'center', inline: 'center' }),
                  );
                }}
              >
                <StepIcon kind={step.kind} />
                <span>{step.label || kinds[step.kind]}</span>
                {step.id === graph.entryId && <small>Entry</small>}
              </button>
            ))}
            {editable && <p>Select a step to edit it. Click its output dot, then another step to connect them.</p>}
          </aside>
        )}
        {node && (
          <fieldset className="workflow-inspector">
            <legend>
              <StepIcon kind={node.kind} /> {kinds[node.kind]}
            </legend>
            <button
              type="button"
              onClick={() => {
                setSelected(null);
                setLinking(null);
              }}
            >
              <ArrowLeft size={14} /> All steps
            </button>
            <label>
              Label
              <input
                disabled={!editable}
                value={node.label}
                maxLength={120}
                onChange={(event) => updateNode(node.id, { label: event.target.value })}
              />
            </label>
            <label>
              Instructions
              <textarea
                disabled={!editable}
                value={node.instruction}
                placeholder={prompts[node.kind]}
                maxLength={8000}
                onChange={(event) => updateNode(node.id, { instruction: event.target.value })}
              />
            </label>
            <details>
              <summary>Position</summary>
              <div className="workflow-coordinates">
                {['x', 'y'].map((axis) => (
                  <label key={axis}>
                    {axis.toUpperCase()}
                    <input
                      type="number"
                      min={45}
                      max={10000}
                      disabled={!editable}
                      value={node[axis]}
                      onChange={(event) => updateNode(node.id, { [axis]: Number(event.target.value) })}
                    />
                  </label>
                ))}
              </div>
            </details>
            <strong className="workflow-outputs">Connections</strong>
            {(node.kind === 'boolean' ? ['true', 'false'] : ['next']).map((exit) => (
              <label key={exit}>
                {exit === 'next' ? 'Next' : exit === 'true' ? 'True' : 'False'}
                <select
                  disabled={!editable}
                  value={graph.edges.find((edge) => edge.from === node.id && edge.exit === exit)?.to ?? ''}
                  onChange={(event) => connect(exit, event.target.value)}
                >
                  <option value="">End path</option>
                  {graph.nodes
                    .filter(({ id }) => id !== node.id)
                    .map(({ id, label }) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                </select>
              </label>
            ))}
            <button
              type="button"
              disabled={!editable || graph.entryId === node.id}
              onClick={() => edit({ ...graph, entryId: node.id })}
            >
              <Flag size={14} /> {graph.entryId === node.id ? 'Entry step' : 'Set as entry'}
            </button>
            <button type="button" disabled={!editable} onClick={() => setConfirmation('remove')}>
              <Trash2 size={13} />
              Remove node
            </button>
          </fieldset>
        )}
      </div>
      {run?.phase === 'review' && (
        <section className="workflow-review" aria-label="Human review">
          <strong>
            <Hand size={16} /> Human review
          </strong>
          <p>{graph.nodes.find(({ id }) => id === run.nodeId)?.instruction}</p>
          {(run.result || run.prompt) && <pre>{run.result || run.prompt}</pre>}
        </section>
      )}
      <footer>
        <div className="workflow-zoom">
          <button
            type="button"
            aria-label="Zoom out"
            disabled={!graph.nodes.length || zoom <= 0.25}
            onClick={() => changeZoom(Math.max(0.25, zoom - 0.15))}
          >
            <Minus size={14} />
          </button>
          <button type="button" title="Reset zoom" onClick={() => changeZoom(1)}>
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            aria-label="Zoom in"
            disabled={!graph.nodes.length || zoom >= 2}
            onClick={() => changeZoom(Math.min(2, zoom + 0.15))}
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
        <span className="workflow-save-state" role="status">
          {pending ? 'Updating…' : draft ? 'Unsaved changes' : remote && !remote.locked ? 'Saved' : ''}
        </span>
        {remote?.locked && (
          <button type="button" disabled={pending || run.phase === 'stopping'} onClick={() => action('stop')}>
            <Square size={13} /> Stop
          </button>
        )}
        {run?.phase === 'review' && (
          <button type="button" disabled={pending} onClick={() => action('approve')}>
            <Check size={15} /> Approve
          </button>
        )}
        {['failed', 'interrupted'].includes(run?.phase) && (
          <button type="button" disabled={pending} onClick={() => action('retry')}>
            <RotateCcw size={14} /> Retry step
          </button>
        )}
        {!remote?.locked && (
          <button
            type="button"
            className="workflow-save"
            disabled={!editable || !draft}
            onClick={() =>
              void submit(
                () =>
                  api.workflow.save({
                    chatId,
                    revision: draft.revision,
                    agentic,
                    graph: graph.nodes.length ? graph : null,
                  }),
                true,
              )
            }
          >
            <Save size={14} /> Save
          </button>
        )}
      </footer>
      {confirmation && (
        <WorkflowConfirmation
          removing={confirmation === 'remove'}
          onCancel={() => setConfirmation(null)}
          onConfirm={() => {
            setConfirmation(null);
            if (confirmation === 'discard') onClose();
            else if (editable) remove();
          }}
        />
      )}
    </dialog>
  );
}
