import { createContext, useContext, useEffect, useState } from 'react';
export const WorkflowContext = createContext(null);
export const useWorkflowManager = () => useContext(WorkflowContext);
const api = window.golem.workflow;
export function useProjectWorkflows(snapshot, showRun) {
  const projectId = snapshot.currentProjectId;
  const items = snapshot.workflowLibrary ?? [];
  const [active, setActive] = useState(false);
  const [selection, select] = useState({});
  const [docs, setDocs] = useState({});
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [views] = useState(() => new Map());
  const key = selection[projectId];
  const doc = docs[key];
  const local = Object.values(docs).filter((d) => d.projectId === projectId && !d.id);
  const pending = Object.entries(snapshot.workflows ?? {}).filter(
    ([id, status]) =>
      status.draftId && snapshot.workspace?.threads?.some((t) => t.id === id) && !local.some((d) => d.chatId === id),
  );
  const dirty = Object.values(docs).some((d) => (d.dirty && !d.runId) || d.edited);
  useEffect(() => {
    if (!dirty) return;
    const guard = (e) => {
      if (!window.confirm('Discard unsaved workflow edits and close?')) e.preventDefault();
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty]);
  function choose(id) {
    select((old) => ({ ...old, [projectId]: id }));
    setError('');
  }
  function create(source = {}) {
    if (!projectId) return;
    const id = source.runId ?? crypto.randomUUID();
    const next = {
      projectId,
      name: '',
      graph: { nodes: [], edges: [], entryId: '' },
      revision: 0,
      ...source,
      key: id,
      dirty: true,
    };
    setDocs((old) => ({ ...old, [id]: old[id] ?? next }));
    choose(id);
    setActive(true);
  }
  async function open(id) {
    setActive(true);
    if (!id) return;
    choose(id);
    if (docs[id]?.dirty || (docs[id]?.revision === items.find((x) => x.id === id)?.revision && docs[id])) return;
    try {
      const data = await api.getDefinition({ projectId, id });
      setDocs((old) => (old[id]?.dirty ? old : { ...old, [id]: { ...data, key: id } }));
    } catch (e) {
      setError(e.message);
    }
  }
  async function openDraft(chatId) {
    try {
      const { draft } = await api.get(chatId);
      if (draft && draft.projectId === projectId) create(draft);
    } catch (e) {
      setError(e.message);
    }
  }
  function patch(change) {
    setError('');
    setDocs((old) => ({ ...old, [key]: { ...old[key], ...change, dirty: true, edited: true } }));
  }
  async function persist(action) {
    if (!doc || saving) return;
    const discard = action === 'discard',
      remove = action === 'remove',
      copy = action === 'copy';
    if (
      (discard || remove) &&
      !window.confirm(
        remove ? 'Delete this project workflow? Existing runs will keep their copy.' : 'Discard this workflow draft?',
      )
    )
      return;
    setSaving(true);
    setError('');
    try {
      let next;
      const input = { ...doc, expectedRevision: doc.revision };
      if (remove) await api.deleteDefinition(input);
      else if (discard) {
        if (doc.runId) await api.discardDraft(input);
        if (doc.id) next = await api.getDefinition(input);
      } else if (copy) {
        create({ name: doc.name + ' copy', graph: doc.graph });
        return;
      } else next = await api.saveDefinition(input);
      setDocs((old) => {
        const updated = { ...old };
        delete updated[key];
        if (next) updated[next.id] = { ...next, key: next.id, canvasKey: doc.canvasKey ?? key };
        return updated;
      });
      select((old) => (old[projectId] === key ? { ...old, [projectId]: next?.id } : old));
      if (next && views.has(key)) views.set(next.id, views.get(key));
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }
  return {
    active,
    close: () => setActive(false),
    open,
    create,
    openDraft,
    showRun,
    doc,
    key,
    items,
    local,
    pending,
    projectId,
    error,
    saving,
    patch,
    persist,
    docs,
    projects: snapshot.projects ?? [],
    switchProject: async (id) => {
      try {
        await window.golem.projects.open(id);
        setError('');
      } catch (e) {
        setError(e.message);
      }
    },
    views,
  };
}
