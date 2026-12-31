import { useState } from 'react';
import { useWorkflowManager } from '../hooks/useWorkflowManager.js';
export function WorkflowRun({ chatId, snapshot, refresh, readOnly }) {
  const manager = useWorkflowManager();
  const [error, fail] = useState('');
  const [busy, setBusy] = useState(false);
  const run = snapshot?.run;
  const node = snapshot?.graph?.nodes.find((n) => n.id === run?.nodeId);
  const retry = ['failed', 'interrupted'].includes(run?.phase);
  const definition = manager.items.find((d) => d.id === run?.workflowId);
  async function act(action) {
    setBusy(true);
    fail('');
    try {
      await window.golem.workflow.action({
        chatId,
        runId: run.id,
        nodeId: run.nodeId,
        version: snapshot.version,
        action,
      });
    } catch (e) {
      fail(e.message);
    } finally {
      setBusy(false);
      refresh();
    }
  }
  return (
    <div className="wm-run">
      {snapshot?.creationError && <p role="alert">{snapshot.creationError}</p>}
      {snapshot?.draft && !readOnly && <button onClick={() => manager.openDraft(chatId)}>Open workflow draft</button>}
      {run && (
        <>
          <strong title={run.workflowName}>
            {run.workflowName ?? (run.phase === 'authoring' ? 'Creating workflow' : 'Legacy workflow')}
          </strong>
          {definition && definition.revision !== run.workflowRevision && <small>Newer revision available</small>}
          {snapshot.locked && node && (run.phase !== 'review' || node.instruction !== node.label) && (
            <p>{node.label}</p>
          )}
          {run.phase === 'review' && (
            <>
              <p>{node?.instruction}</p>
              <pre>{run.result || run.prompt}</pre>
            </>
          )}
          {run.error && <p>{run.error}</p>}
          {retry && <p>Retrying may repeat changes already made.</p>}
          {snapshot.locked && !readOnly && (
            <div>
              {run.phase === 'review' && (
                <button disabled={busy} onClick={() => act('approve')}>
                  Approve
                </button>
              )}
              {retry && (
                <button disabled={busy} onClick={() => act('retry')}>
                  Retry step
                </button>
              )}
              <button disabled={busy || run.phase === 'stopping'} onClick={() => act('stop')}>
                Stop
              </button>
            </div>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
