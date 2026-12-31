import { useEffect, useId, useRef, useState } from 'react';
import { ArrowRight, Plus, Workflow as WorkflowIcon, X } from 'lucide-react';
import '../styles/workflow.css';

const api = window.golem;
const emptyGraph = { entryId: '', nodes: [], edges: [] };
const kinds = { process: 'Process', boolean: 'Boolean', review: 'Human Review' };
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
    const x = 100 + (graph.nodes.length % 4) * 174;
    const y = 85 + Math.floor(graph.nodes.length / 4) * 120;
    edit({
      ...graph,
      entryId: graph.entryId || id,
      nodes: [...graph.nodes, { id, kind, label: kinds[kind], instruction: '', x, y }],
    });
    setSelected(id);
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

  const width = Math.max(480, ...graph.nodes.map(({ x }) => x + 135));
  const height = Math.max(360, ...graph.nodes.map(({ y }) => y + 100));
  return (
    <dialog
      ref={dialog}
      className="workflow-dialog"
      aria-label="Thread workflow"
      onCancel={(event) => {
        event.preventDefault();
        if (linking) setLinking(null);
        else onClose();
      }}
    >
      <header>
        <h2>Workflow</h2>
        <label className="workflow-agentic">
          <input
            type="checkbox"
            checked={agentic}
            disabled={!editable}
            onChange={(event) => edit(graph, event.target.checked)}
          />
          Agentic
        </label>
        <button type="button" onClick={onClose} aria-label="Close Workflow" autoFocus>
          <X size={18} />
        </button>
      </header>
      {error && (
        <p className="workflow-error" role="alert">
          {error}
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
                <span className={'workflow-symbol ' + kind} />
                {label}
                <Plus size={12} className="workflow-add" aria-hidden="true" />
              </button>
            ))}
          </div>
          {linking && editable && (
            <div className="workflow-link-hint" role="status">
              <ArrowRight size={13} aria-hidden="true" /> Select a destination node.
              <button type="button" onClick={() => setLinking(null)}>
                Cancel
              </button>
            </div>
          )}
          <div className="workflow-scroll">
            <div className="workflow-canvas" style={{ width, height }}>
              <WorkflowEdges graph={graph} selected={selected} path={run?.path ?? []} />
              {!graph.nodes.length && <p className="workflow-canvas-empty">Add a node to start your workflow.</p>}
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
                      drag.current = { id: item.id, x: event.clientX - item.x, y: event.clientY - item.y };
                      event.currentTarget.setPointerCapture(event.pointerId);
                    }}
                    onPointerMove={(event) => {
                      const origin = drag.current;
                      if (!editable || origin?.id !== item.id) return;
                      updateNode(item.id, {
                        x: Math.min(10000, Math.max(72, Math.round(event.clientX - origin.x))),
                        y: Math.min(10000, Math.max(45, Math.round(event.clientY - origin.y))),
                      });
                    }}
                    onLostPointerCapture={() => {
                      drag.current = null;
                    }}
                  >
                    <span className={'workflow-symbol ' + item.kind} />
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
        {node && (
          <fieldset className="workflow-inspector" disabled={!editable}>
            <legend>{kinds[node.kind]}</legend>
            <label>
              Label
              <input
                value={node.label}
                maxLength={120}
                onChange={(event) => updateNode(node.id, { label: event.target.value })}
              />
            </label>
            <label>
              Instructions
              <textarea
                value={node.instruction}
                maxLength={8000}
                onChange={(event) => updateNode(node.id, { instruction: event.target.value })}
              />
            </label>
            <div className="workflow-coordinates">
              {['x', 'y'].map((axis) => (
                <label key={axis}>
                  {axis.toUpperCase()}
                  <input
                    type="number"
                    min={45}
                    max={10000}
                    value={node[axis]}
                    onChange={(event) => updateNode(node.id, { [axis]: Number(event.target.value) })}
                  />
                </label>
              ))}
            </div>
            {(node.kind === 'boolean' ? ['true', 'false'] : ['next']).map((exit) => (
              <label key={exit}>
                {exit === 'next' ? 'Next' : exit === 'true' ? 'True' : 'False'}
                <select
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
              disabled={graph.entryId === node.id}
              onClick={() => edit({ ...graph, entryId: node.id })}
            >
              Set as entry
            </button>
            <button type="button" onClick={remove}>
              Remove node
            </button>
          </fieldset>
        )}
      </div>
      {run?.phase === 'review' && (
        <section className="workflow-review" aria-label="Human review">
          <p>{graph.nodes.find(({ id }) => id === run.nodeId)?.instruction}</p>
          {(run.result || run.prompt) && <pre>{run.result || run.prompt}</pre>}
        </section>
      )}
      <footer>
        {remote?.locked && (
          <button type="button" disabled={pending || run.phase === 'stopping'} onClick={() => action('stop')}>
            Stop
          </button>
        )}
        {run?.phase === 'review' && (
          <button type="button" disabled={pending} onClick={() => action('approve')}>
            Approve
          </button>
        )}
        {['failed', 'interrupted'].includes(run?.phase) && (
          <button type="button" disabled={pending} onClick={() => action('retry')}>
            Retry step
          </button>
        )}
        {!remote?.locked && (
          <button
            type="button"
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
            Save
          </button>
        )}
      </footer>
    </dialog>
  );
}
