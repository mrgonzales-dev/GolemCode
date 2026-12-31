import { useState } from 'react';
import { Workflow, Plus, PanelLeft, Search, FilePenLine } from 'lucide-react';
import { useWorkflowManager } from '../hooks/useWorkflowManager.js';
import { WorkflowCanvas } from './WorkflowCanvas.jsx';
import '../styles/workflowManager.css';

function WorkflowLibrary({ hide }) {
  const { projectId, projects, switchProject, items, local, pending, docs, key, open, create, openDraft, saving } =
    useWorkflowManager();
  const [query, search] = useState('');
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
        {pending.map(([id]) => (
          <button
            key={id}
            onClick={() => {
              void openDraft(id);
              hide(true);
            }}
          >
            <FilePenLine size={15} />
            Review generated draft
          </button>
        ))}
        {matches.map((item) => {
          const id = item.id ?? item.key;
          const name = docs[id]?.name || item.name || 'Untitled workflow';
          return (
            <button
              key={id}
              title={name}
              aria-pressed={key === id}
              onClick={() => {
                void open(id);
                hide(true);
              }}
            >
              <Workflow size={15} />
              <span>{name}</span>
              {docs[id]?.dirty && <small>•</small>}
            </button>
          );
        })}
        {!matches.length && query && <p>No matching workflows</p>}
      </div>
    </aside>
  );
}

export function WorkflowManager() {
  const { doc, projectId, error, create, items, views, close } = useWorkflowManager();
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
