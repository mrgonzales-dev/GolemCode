import { ArrowLeft, Flag, Trash2 } from 'lucide-react';
const prompts = {
  process: 'Describe the work to perform…',
  boolean: 'What condition should be true or false?',
  review: 'What should the reviewer check?',
};

export function WorkflowInspector({ node, graph, editable, updateNode, connect, edit, heading, onBack, onRemove }) {
  return (
    <fieldset className="workflow-inspector">
      <legend>{heading}</legend>
      <button
        type="button"
        onClick={() => {
          onBack();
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
      <button type="button" disabled={!editable} onClick={() => onRemove()}>
        <Trash2 size={13} />
        Remove node
      </button>
    </fieldset>
  );
}
