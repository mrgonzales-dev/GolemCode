import { randomUUID } from 'node:crypto';
import { workflowNameKey } from '../../shared/workflowNames.js';
import { validateWorkflowGraph } from '../chat/workflowGraph.mjs';

export class WorkflowLibrary {
  constructor(db) {
    this.db = db;
  }
  list(projectId) {
    return this.db
      .prepare(
        'SELECT id,name,revision,updated,project_id AS projectId FROM project_workflows WHERE project_id=? ORDER BY name_key',
      )
      .all(projectId);
  }
  get(projectId, id) {
    const row = this.db
      .prepare(
        'SELECT id,name,revision,updated,graph,project_id AS projectId FROM project_workflows WHERE project_id=? AND id=?',
      )
      .get(projectId, id);
    if (!row) throw Error('Workflow unavailable. Choose a workflow again.');
    return { ...row, graph: JSON.parse(row.graph) };
  }
  save({ projectId, id, expectedRevision, name, graph }) {
    if (!this.db.prepare('SELECT id FROM projects WHERE id=? AND deleted_at IS NULL').get(projectId))
      throw Error('Project unavailable.');
    name = name.trim();
    const key = workflowNameKey(name);
    if (!key || /["\p{Cc}]/u.test(key)) throw Error('Enter a name without quotes or line breaks.');
    const data = JSON.stringify(validateWorkflowGraph(graph));
    if (
      this.db
        .prepare('SELECT id FROM project_workflows WHERE project_id=? AND name_key=? AND id<>?')
        .get(projectId, key, id ?? '')
    )
      throw Error('This project already has a workflow with that name.');
    if (id) {
      const result = this.db
        .prepare(
          'UPDATE project_workflows SET name=?,name_key=?,graph=?,updated=?,revision=revision+1 WHERE project_id=? AND id=? AND revision=?',
        )
        .run(name, key, data, Date.now(), projectId, id, expectedRevision);
      if (!result.changes) throw Error('Workflow changed. Save a copy or discard your edits to reload.');
    } else {
      if (expectedRevision !== 0) throw Error('Invalid workflow revision.');
      id = randomUUID();
      this.db
        .prepare('INSERT INTO project_workflows VALUES(?,?,?,?,1,?,?)')
        .run(id, projectId, name, key, data, Date.now());
    }
    return this.get(projectId, id);
  }
  remove({ projectId, id, expectedRevision }) {
    if (
      !this.db
        .prepare('DELETE FROM project_workflows WHERE project_id=? AND id=? AND revision=?')
        .run(projectId, id, expectedRevision).changes
    )
      throw Error('Workflow changed. Refresh and try again.');
  }
}

export function migrateWorkflows(db) {
  db.exec(
    'CREATE TABLE project_workflows(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,name TEXT NOT NULL,name_key TEXT NOT NULL,revision INTEGER NOT NULL,graph TEXT NOT NULL,updated INTEGER NOT NULL,UNIQUE(project_id,name_key))',
  );
  const rows = db
    .prepare(
      'SELECT w.*,c.title,c.project_id FROM thread_workflows w JOIN chats c ON c.id=w.chat_id WHERE c.project_id IS NOT NULL ORDER BY w.chat_id',
    )
    .all();
  for (const row of rows) {
    const state = JSON.parse(row.data);
    if (!state.graph) continue;
    const base =
      row.title
        .normalize('NFKC')
        .replace(/["\p{Cc}]/gu, ' ')
        .trim() || 'Workflow';
    let name = base,
      i = 2;
    while (
      db
        .prepare('SELECT 1 FROM project_workflows WHERE project_id=? AND name_key=?')
        .get(row.project_id, workflowNameKey(name))
    )
      name = base + ' ' + i++;
    const id = randomUUID();
    db.prepare('INSERT INTO project_workflows VALUES(?,?,?,?,1,?,?)').run(
      id,
      row.project_id,
      name,
      workflowNameKey(name),
      JSON.stringify(state.graph),
      Date.now(),
    );
    if (state.run?.graph) {
      Object.assign(state.run, { workflowName: name, workflowId: id, workflowRevision: 1 });
      db.prepare('UPDATE thread_workflows SET data=? WHERE chat_id=?').run(JSON.stringify(state), row.chat_id);
    }
  }
}
