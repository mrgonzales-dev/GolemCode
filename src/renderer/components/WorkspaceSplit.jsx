import { useRef, useState } from 'react';
import { clampRatio } from '../../shared/workspaceLayout.js';
import { WorkspacePane } from './WorkspacePane.jsx';

export function WorkspaceSplit({ node, ...props }) {
  if (!node || typeof node !== 'object') return null;
  if (node.type === 'pane') {
    const thread =
      node.threadId === null || node.threadId === undefined ? null : (props.threadsById?.get(node.threadId) ?? null);
    return (
      <WorkspacePane
        key={node.id}
        pane={node}
        thread={thread}
        active={props.activeTabId === props.tabId && props.focusedPaneId === node.id}
        project={props.project}
        snapshot={props.snapshot}
        drafts={props.drafts}
        questionDrafts={props.questionDrafts}
        voice={props.voice}
        voiceActiveKey={props.voiceActiveKey}
        dictationShortcut={props.dictationShortcut}
        onFocusPane={props.onFocusPane}
        onSplitPane={props.onSplitPane}
        onClosePane={props.onClosePane}
        onResetPane={props.onResetPane}
        onMaximizePane={props.onMaximizePane}
        onOpenSettings={props.onOpenSettings}
        onOpenFile={props.onOpenFile}
        onRenameThread={props.onRenameThread}
        onRemoveThread={props.onRemoveThread}
        onUpdateThreadSummary={props.onUpdateThreadSummary}
        onVoiceFocus={props.onVoiceFocus}
        onError={props.onError}
      />
    );
  }
  if (node.type === 'split') return <WorkspaceSplitBranch node={node} {...props} />;
  return null;
}

function WorkspaceSplitBranch({ node, ...props }) {
  const horizontal = node.direction !== 'vertical';
  const [ratioState, setRatioState] = useState({ prop: node.ratio, value: node.ratio });
  if (ratioState.prop !== node.ratio) {
    setRatioState({ prop: node.ratio, value: node.ratio });
  }
  const ratio = ratioState.value;
  const [dragging, setDragging] = useState(false);
  const containerRef = useRef(null);
  const ratioRef = useRef(node.ratio);

  function ratioFromPointer(event) {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return ratioRef.current;
    const size = horizontal ? rect.width : rect.height;
    if (!size) return ratioRef.current;
    const offset = horizontal ? event.clientX - rect.left : event.clientY - rect.top;
    return clampRatio(offset / size);
  }

  function beginDrag(event) {
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    ratioRef.current = ratio;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDragging(true);
  }

  function moveDrag(event) {
    if (!dragging) return;
    const next = ratioFromPointer(event);
    ratioRef.current = next;
    setRatioState((state) => ({ ...state, value: next }));
  }

  function endDrag(event) {
    if (!dragging) return;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDragging(false);
    props.onResizeSplit?.(node.id, ratioRef.current);
  }

  function cancelDrag(event) {
    if (!dragging) return;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDragging(false);
    ratioRef.current = node.ratio;
    setRatioState({ prop: node.ratio, value: node.ratio });
  }

  function resetRatio(event) {
    event.preventDefault();
    event.stopPropagation();
    ratioRef.current = 0.5;
    setRatioState((state) => ({ ...state, value: 0.5 }));
    props.onResizeSplit?.(node.id, 0.5);
  }

  function resizeWithKeyboard(event) {
    const decrease = horizontal ? 'ArrowLeft' : 'ArrowUp';
    const increase = horizontal ? 'ArrowRight' : 'ArrowDown';
    if (event.key !== decrease && event.key !== increase) return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.shiftKey ? 0.1 : 0.05;
    const next = clampRatio(ratio + (event.key === decrease ? -step : step));
    ratioRef.current = next;
    setRatioState((state) => ({ ...state, value: next }));
    props.onResizeSplit?.(node.id, next);
  }

  return (
    <div
      ref={containerRef}
      className={'workspace-split ' + (horizontal ? 'horizontal' : 'vertical') + (dragging ? ' dragging' : '')}
    >
      <div className="workspace-split-child" style={{ flexBasis: `${ratio * 100}%` }}>
        <WorkspaceSplit node={node.first} {...props} />
      </div>
      <div
        className={'workspace-gutter' + (dragging ? ' dragging' : '')}
        role="separator"
        aria-label="Resize panes"
        aria-orientation={horizontal ? 'vertical' : 'horizontal'}
        aria-valuemin={15}
        aria-valuemax={85}
        aria-valuenow={Math.round(ratio * 100)}
        tabIndex={0}
        onPointerDown={beginDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={cancelDrag}
        onDoubleClick={resetRatio}
        onKeyDown={resizeWithKeyboard}
      />
      <div className="workspace-split-child" style={{ flexBasis: `${(1 - ratio) * 100}%` }}>
        <WorkspaceSplit node={node.second} {...props} />
      </div>
    </div>
  );
}
