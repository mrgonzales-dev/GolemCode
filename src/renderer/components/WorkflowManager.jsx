import { useState } from 'react';
import { Workflow, Plus, PanelLeft, Search, FilePenLine, Trash2 } from 'lucide-react';
import { useWorkflowManager } from '../hooks/useWorkflowManager.js';
import { WorkflowCanvas } from './WorkflowCanvas.jsx';
import { WorkflowConfirmDialog } from './WorkflowConfirmDialog.jsx';
import '../styles/workflowManager.css';

function WorkflowRow({ item, name, children, ...props }) {
  const { requestRemoval, saving } = useWorkflowManager();
  const label = item.id ? 'Delete ' + name : 'Discard draft ' + name;
  return (
    <div className="wm-row">
      <button {...props} title={name}>
        {children}
      </button>
      <button disabled={saving} aria-label={label} title={label} onClick={() => requestRemoval(item, name)}>
        <Trash2 size={15} />
      </button>
    </div>
  );
}

function WorkflowLibrary({ hide }) {
  const { projectId, projects, switchProject, items, local, pending, docs, key, open, create, openDraft, saving } =
    useWorkflowManager();
  const [query, search] = useState('');
  const generated = pending
    .map(([chatId, status]) => ({
      chatId,
      runId: status.draftId,
      name: status.draftName || 'Generated draft',
    }))
    .filter((item) => item.name.toLowerCase().includes(query.trim().toLowerCase()));
  const matches = [...local, ...items].filter((item) =>
    (docs[item.id ?? item.key]?.name ?? item.name).toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <aside className="wm-library">
      <div className="wm-title">
        Workflows
        <button aria-label="Collapse library" onClick={hide}>
          <PanelLeft size={15} />
        </button>
      </div>
      <select
        className="wm-project"
        aria-label="Workflow project"
        value={projectId ?? ''}
        onChange={(event) => switchProject(event.target.value)}
      >
        {!projectId && <option value="">Select a project</option>}
        {projects.map((project) => (
          <option key={project.id} value={project.id}>
            {project.title}
          </option>
        ))}
      </select>
      <button
        className="wm-new"
        disabled={saving || !projectId}
        onClick={() => {
          create();
          hide(true);
        }}
      >
        <Plus size={16} />
        New workflow
      </button>
      <label>
        <Search size={14} />
        <input type="search" placeholder="Search workflows" value={query} onChange={(e) => search(e.target.value)} />
      </label>
      <div className="wm-list">
        {generated.map((draft) => (
          <WorkflowRow
            item={draft}
            name={draft.name}
            key={draft.runId}
            onClick={() => {
              void openDraft(draft.chatId);
              hide(true);
            }}
          >
            <FilePenLine size={15} />
            <span>{draft.name}</span>
          </WorkflowRow>
        ))}
        {matches.map((item) => {
          const id = item.id ?? item.key;
          const name = docs[id]?.name || item.name || 'Untitled workflow';
          return (
            <WorkflowRow
              item={item}
              name={name}
              key={id}
              aria-pressed={key === id}
              onClick={() => {
                void open(id);
                hide(true);
              }}
            >
              <Workflow size={15} />
              <span>{name}</span>
              {docs[id]?.dirty && <small>•</small>}
            </WorkflowRow>
          );
        })}
        {!matches.length && !generated.length && query && <p>No matching workflows</p>}
      </div>
    </aside>
  );
}

export function WorkflowManager() {
  const { doc, projectId, error, create, items, views, close, target, confirmRemoval, cancelRemoval } =
    useWorkflowManager();
  const [drawer, setDrawer] = useState(null);
  const [panel, setPanel] = useState(null);
  const showLibrary = drawer ?? true;
  return (
    <section
      className="wm"
      data-auto-library={drawer === null && Boolean(doc)}
      aria-label="Workflow Manager"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.target.closest('dialog')) {
          e.stopPropagation();
          if (panel) setPanel(null);
          else if (drawer) setDrawer(false);
          else close();
        }
      }}
    >
      {target && (
        <WorkflowConfirmDialog
          title={target.id ? 'Delete workflow?' : 'Discard workflow draft?'}
          description={
            target.id
              ? `Delete “${target.name}” from this project? Existing runs keep their copy.`
              : `“${target.name}” and all its steps will be permanently removed.`
          }
          confirmLabel={target.id ? 'Delete workflow' : 'Discard draft'}
          onCancel={cancelRemoval}
          onConfirm={confirmRemoval}
        />
      )}
      {showLibrary && (
        <WorkflowLibrary
          hide={(narrow) => {
            if (narrow !== true || document.querySelector('.wm')?.clientWidth < 960) setDrawer(false);
          }}
        />
      )}
      <div className="wm-main">
        {error && (
          <div role="alert" className="workflow-error">
            {error}
          </div>
        )}
        {doc ? (
          <WorkflowCanvas
            key={doc.canvasKey ?? doc.key}
            view={views.get(doc.key)}
            onView={(v) => views.set(doc.key, v)}
            panel={panel}
            setPanel={(v) => {
              setPanel(v);
              if (v && document.querySelector('.wm')?.clientWidth < 960) setDrawer(false);
            }}
            library={() => {
              const narrow = document.querySelector('.wm')?.clientWidth < 960;
              if (narrow) setPanel(null);
              setDrawer(!(drawer ?? !narrow));
            }}
          />
        ) : (
          <div className="wm-empty">
            <h2>
              {!projectId ? 'Select a project' : items.length ? 'Choose a workflow' : 'Create your first workflow'}
            </h2>
            {projectId && (
              <>
                <p>Build a sequence of steps, decisions and human reviews.</p>
                <button onClick={() => create()}>
                  <Plus size={15} /> New workflow
                </button>
                {!showLibrary && <button onClick={() => setDrawer(true)}>Open library</button>}
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
