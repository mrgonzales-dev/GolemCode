import { randomUUID } from 'node:crypto';
import { decodeAttachments, encodeAttachments } from '../storage/codec.mjs';
import { parseWorkflowResult, validateWorkflowGraph } from './workflowGraph.mjs';

const terminal = new Set(['completed', 'stopped', 'authoring-failed']);
const owns = (run) => Boolean(run && !terminal.has(run.phase));
function finalText(providerRun) {
  const item = providerRun.turn.items.findLast((item) => item.kind === 'text');
  return item?.id === providerRun.workflowFinalTextId ? (item?.text ?? '') : '';
}

export class Workflow {
  constructor(chat) {
    this.chat = chat;
    this.seenEvents = new Set();
  }

  read(id) {
    return this.chat.store?.getWorkflow(id) ?? { version: 0, revision: 0, agentic: false, graph: null, run: null };
  }

  locked(id) {
    return owns(this.read(id).run);
  }

  view(id) {
    if (!id) throw new Error('Open a thread to use Workflow.');
    this.chat.targetRecord(id);
    const state = this.read(id);
    const { run } = state;
    return {
      revision: state.revision,
      version: state.version,
      agentic: state.agentic,
      graph: run?.phase === 'authoring' ? run.candidate : owns(run) && run.graph ? run.graph : state.graph,
      locked: owns(run),
      run: run && {
        id: run.id,
        phase: run.phase,
        nodeId: run.nodeId,
        path: run.path,
        error: run.error,
        result: run.result,
        prompt: run.prompt,
      },
    };
  }

  saveRecord(record) {
    if (!this.chat.store || this.chat.readOnlyRecords || this.chat.closing) {
      throw new Error('Workflow storage is unavailable.');
    }
    this.chat.saveWorkflowThread(record);
  }

  write(id, state, patch) {
    const updated = this.chat.store.writeWorkflow(id, state.version, { ...state, ...patch });
    this.chat.emit();
    return updated;
  }

  save(id, { revision, graph, agentic }) {
    this.view(id);
    const state = this.read(id);
    if (owns(state.run)) throw new Error('The workflow is locked.');
    if (state.revision !== revision) throw new Error('The workflow changed. Refresh and try again.');
    if (typeof agentic !== 'boolean') throw new Error('Choose whether Agentic is on.');
    const valid = graph === null ? null : validateWorkflowGraph(graph);
    this.saveRecord(this.chat.targetRecord(id));
    this.write(id, state, { graph: valid, agentic, revision: revision + 1, run: null });
    return this.view(id);
  }

  clear(id) {
    this.view(id);
    const state = this.read(id);
    if (owns(state.run)) throw new Error('The workflow is locked.');
    this.saveRecord(this.chat.targetRecord(id));
    this.write(id, state, { graph: null, revision: state.revision + 1, run: null });
    return this.view(id);
  }

  async start({ chatId, prompt, model, attachments = [], mode = 'auto' }) {
    const record = this.chat.targetRecord(chatId);
    if (!chatId || record.parentId || !String(prompt ?? '').trim())
      throw new Error('Enter a workflow task in a root thread.');
    const related = [record, ...(this.chat.agents ?? []).filter((agent) => agent.parentId === chatId)];
    const state = this.read(chatId);
    if (owns(state.run) || related.some((entry) => this.chat.runs.has(entry.id) || this.chat.resumePendingFor(entry))) {
      throw new Error('Wait for the thread and its agents to become idle.');
    }
    const plan = mode === 'plan';
    const implement = mode === 'implement';
    const authoring = plan || (!implement && state.agentic);
    if (!authoring && !state.graph) throw new Error('Save a workflow or turn on Agentic first.');
    const prepared = this.chat.resolveMessage({ text: prompt, attachments, model });
    this.chat.assertProviderEnabled(prepared.selection);
    if (authoring && (!this.chat.mcp || this.chat.providerCapabilities(prepared.selection).mcp !== true)) {
      throw new Error('The selected provider cannot author workflows.');
    }
    this.saveRecord(record);
    const nextState = authoring ? { ...state, agentic: true } : state;
    const run = {
      id: randomUUID(),
      phase: authoring ? 'authoring' : 'ready',
      nodeId: authoring ? null : nextState.graph.entryId,
      graph: authoring ? null : nextState.graph,
      candidate: authoring ? nextState.graph : null,
      candidateRevision: 0,
      selectedRevision: null,
      revision: nextState.revision,
      selection: prepared.selection,
      prompt: prepared.prompt,
      attachments: encodeAttachments(prepared.attachments),
      path: [],
      result: '',
      queueWasHeld: Boolean(record.queueHeld),
      executeAfterAuthoring: !plan,
    };
    const command = plan ? '/workflow-plan ' : implement ? '/workflow-implement ' : '/workflow ';
    const now = Date.now();
    const task = {
      id: randomUUID(),
      text: command + prepared.prompt,
      items: [],
      attachments: prepared.names,
      images: prepared.media.map(({ id, name, mime }) => ({ id, name, mime })),
      status: 'completed',
      created: now,
      finished: now,
    };
    this.chat.store.startWorkflow(
      chatId,
      nextState.version,
      { ...nextState, run },
      task,
      record.turns.length,
      prepared.media,
    );
    record.turns.push(task);
    if (record.turns.length === 1) record.title = prepared.prompt.replace(/\s+/g, ' ').slice(0, 58);
    record.updated = now;
    this.chat.persistChat(record);
    this.chat.emit();
    await this.dispatch(record);
    return { sent: true };
  }

  prompt(run, node) {
    if (run.phase === 'authoring') {
      return [
        'Author a workflow for the task below. Do not execute the task in this turn.',
        'Use workflow_get and workflow_save_graph. Select the final candidate with workflow_select_candidate.',
        'The graph has entryId, nodes, and edges. Nodes have id, kind (process, boolean, review), label, instruction, x, y.',
        'Edges have from, to, and exit (next, true, false). Connect both Boolean exits. Keep all nodes reachable and avoid loops.',
        'Task: ' + run.prompt,
      ].join('\n');
    }
    const ending =
      node.kind === 'boolean'
        ? 'Evaluate the condition. End with exactly WORKFLOW_TRUE or WORKFLOW_FALSE on its own line. If uncertain, explain and omit the marker.'
        : 'Carry out only this node. Report the result and end with WORKFLOW_DONE on its own line when finished.';
    return [
      'Original workflow task: ' + run.prompt,
      'Current workflow node: ' + node.label,
      node.instruction,
      run.result && 'Previous result:\n' + run.result,
      ending,
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  async dispatch(record) {
    const state = this.read(record.id);
    const { run } = state;
    if (this.chat.closing || !run || this.chat.runs.has(record.id)) return;
    if (run.phase !== 'ready' && !(run.phase === 'authoring' && !run.turnId)) return;
    const node = run.graph?.nodes.find(({ id }) => id === run.nodeId);
    if (node?.kind === 'review') {
      this.write(record.id, state, { run: { ...run, phase: 'review' } });
      return;
    }
    const turnId = randomUUID();
    const phase = run.phase === 'authoring' ? 'authoring' : 'running';
    this.write(record.id, state, { run: { ...run, phase, turnId, error: null } });
    try {
      const prepared = this.chat.resolveMessage({
        text: 'Workflow · ' + (node?.label ?? 'Author workflow'),
        attachments: run.path.length ? [] : decodeAttachments(run.attachments),
        model: run.selection,
      });
      await this.chat.startTurn(
        {
          ...prepared,
          workflowPrompt: this.prompt(run, node),
          workflowTurnId: turnId,
          requireWorkflowMcp: phase === 'authoring',
        },
        record,
      );
    } catch (error) {
      const latest = this.read(record.id);
      if (latest.run?.turnId !== turnId || latest.run.phase !== phase) return;
      this.fail(record, latest, error.message);
      throw error;
    }
  }

  acceptEvent(event) {
    if (!event.id) return true;
    const key = event.threadId + ':' + event.id;
    if (this.seenEvents.has(key)) return false;
    this.seenEvents.add(key);
    if (this.seenEvents.size > 4096) this.seenEvents.delete(this.seenEvents.values().next().value);
    return true;
  }

  authorizedTurn(id, turnId) {
    if (!turnId) return false;
    const run = this.read(id).run;
    return run?.turnId === turnId && ['running', 'authoring'].includes(run.phase);
  }

  fail(record, state, error) {
    const phase = state.run.phase === 'authoring' ? 'authoring-failed' : 'failed';
    this.write(record.id, state, {
      run: {
        ...state.run,
        phase,
        error,
        turnId: null,
        candidate: null,
        attachments: phase === 'authoring-failed' ? '[]' : state.run.attachments,
      },
    });
    if (phase === 'authoring-failed') this.release(record);
  }

  next(record, state, exit, result) {
    const { run } = state;
    const edge = run.graph.edges.find(({ from, exit: label }) => from === run.nodeId && exit === label);
    this.write(record.id, state, {
      run: {
        ...run,
        phase: edge ? 'ready' : 'completed',
        nodeId: edge?.to ?? run.nodeId,
        turnId: null,
        path: [...run.path, run.nodeId],
        attachments: '[]',
        result,
      },
    });
    if (edge) this.schedule(record);
    else this.release(record);
  }

  schedule(record) {
    queueMicrotask(() => {
      void this.dispatch(record).catch(() => {});
    });
  }

  release(record) {
    this.chat.scheduleDrain(record);
    this.chat.flushAgentInjections(record);
  }

  finish(providerRun, status, error) {
    const record = providerRun.chat;
    const state = this.read(record.id);
    const { run } = state;
    if (!run || providerRun.turn.id !== run.turnId || !['running', 'authoring'].includes(run.phase)) return;
    if (status !== 'completed') {
      this.fail(record, state, error || 'The provider turn did not complete.');
      return;
    }
    if (run.phase === 'authoring') {
      if (
        !state.agentic ||
        state.revision !== run.revision ||
        !run.candidate ||
        run.selectedRevision !== run.candidateRevision
      ) {
        this.fail(record, state, 'The agent did not select a valid workflow.');
        return;
      }
      const graph = run.candidate;
      if (run.executeAfterAuthoring === false) {
        this.write(record.id, state, { graph, revision: state.revision + 1, run: null });
        this.release(record);
        return;
      }
      this.write(record.id, state, {
        graph,
        revision: state.revision + 1,
        run: {
          ...run,
          graph,
          candidate: null,
          revision: state.revision + 1,
          phase: 'ready',
          nodeId: graph.entryId,
          turnId: null,
        },
      });
      this.schedule(record);
      return;
    }
    const node = run.graph.nodes.find(({ id }) => id === run.nodeId);
    const text = finalText(providerRun);
    const exit = parseWorkflowResult(node.kind, text);
    if (!exit) this.fail(record, state, 'The node did not return a valid workflow result.');
    else this.next(record, state, exit, text.trimEnd().split(/\r?\n/).slice(0, -1).join('\n').slice(-16000));
  }

  async action({ chatId, runId, nodeId, version, action }) {
    const record = this.chat.targetRecord(chatId);
    const state = this.read(chatId);
    const { run } = state;
    if (!owns(run) || run.id !== runId || run.nodeId !== nodeId || state.version !== version) {
      throw new Error('The workflow changed. Refresh and try again.');
    }
    if (action === 'approve' && run.phase === 'review') this.next(record, state, 'next', run.result);
    else if (action === 'retry' && ['failed', 'interrupted'].includes(run.phase)) {
      this.write(chatId, state, { run: { ...run, phase: 'ready', turnId: null, error: null } });
      await this.dispatch(record);
    } else if (action === 'stop') await this.stop(record);
    else throw new Error('That action is unavailable.');
    return this.view(chatId);
  }

  async stop(record) {
    const state = this.read(record.id);
    if (!owns(state.run)) return false;
    if (state.run.phase === 'stopping') return true;
    // Keep ownership until cancellation settles so queued work cannot race the provider.
    this.write(record.id, state, { run: { ...state.run, phase: 'stopping' } });
    await this.chat.stopRecord(record);
    const latest = this.read(record.id);
    if (latest.run?.id === state.run.id && latest.run.phase === 'stopping') {
      record.queueHeld = state.run.queueWasHeld;
      this.chat.persistChat(record);
      this.write(record.id, latest, {
        run: { ...latest.run, phase: 'stopped', turnId: null, candidate: null, attachments: '[]' },
      });
      this.release(record);
    }
    return true;
  }

  recover(record) {
    const state = this.read(record.id);
    const { run } = state;
    const latest = record.turns.at(-1);
    if (latest?.id === run?.turnId && latest?.status === 'interrupted' && !run.graph) {
      latest.status = 'failed';
      latest.error = 'Workflow authoring was interrupted.';
      this.chat.persistTurn(record, latest);
    }
    if (!owns(run)) return false;
    if (!run.queueWasHeld && record.queueHeld) {
      record.queueHeld = false;
      this.chat.persistChat(record);
    }
    if (run.phase === 'authoring' || (run.phase === 'stopping' && !run.graph)) {
      this.chat.store.writeWorkflow(record.id, state.version, {
        ...state,
        run: {
          ...run,
          phase: 'authoring-failed',
          candidate: null,
          error: 'Authoring was interrupted. Start again with /workflow.',
        },
      });
    } else if (['ready', 'running', 'stopping'].includes(run.phase)) {
      this.chat.store.writeWorkflow(record.id, state.version, {
        ...state,
        run: {
          ...run,
          phase: 'interrupted',
          error: 'The step was interrupted. Check for partial changes before retrying.',
        },
      });
    }
    return true;
  }

  tool(id, action, args = {}) {
    this.view(id);
    const state = this.read(id);
    const { run } = state;
    if (!state.agentic) throw new Error('Turn on Agentic in Workflow to grant access.');
    if (this.chat.closing) throw new Error('GolemCode is closing.');
    const authoring = run?.phase === 'authoring';
    const graph = authoring ? run.candidate : owns(run) ? run.graph : state.graph;
    const revision = authoring ? run.candidateRevision : state.revision;
    if (action === 'get') return { graph, revision, locked: owns(run) && !authoring };
    if (owns(run) && !authoring) throw new Error('The workflow is locked.');
    if (args.expectedRevision !== revision) throw new Error('The workflow changed. Read it again.');
    if (action === 'select') {
      if (!authoring || !graph) throw new Error('Select a valid graph during authoring.');
      this.write(id, state, { run: { ...run, selectedRevision: revision } });
      return { revision };
    }
    const updated = action === 'clear' ? null : validateWorkflowGraph(args.graph);
    if (authoring) {
      this.write(id, state, {
        run: { ...run, candidate: updated, candidateRevision: revision + 1, selectedRevision: null },
      });
    } else {
      this.write(id, state, { graph: updated, revision: revision + 1, run: null });
    }
    return { revision: revision + 1 };
  }
}
