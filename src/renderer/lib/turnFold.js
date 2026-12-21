import { formatDuration } from './format.js';

const isFoldable = (item) => item.kind === 'reasoning' || item.kind === 'tool' || item.kind === 'text';

const isBoundary = (item, finalTextId) =>
  item.id === finalTextId ||
  item.kind === 'steer' ||
  item.kind === 'compaction' ||
  item.kind === 'form' ||
  item.kind === 'permission' ||
  !isFoldable(item);

export function buildTurnBlocks(turn) {
  const items = (turn?.items ?? []).filter((item) => item.kind !== 'notice');
  let finalTextId;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item.kind === 'text' && typeof item.text === 'string' && item.text.trim()) {
      finalTextId = item.id;
      break;
    }
  }
  if (turn?.status !== 'completed' || !Number.isFinite(turn?.finished) || finalTextId === undefined) {
    return items.map((item) => ({ type: 'item', item }));
  }

  const blocks = [];
  let group = [];
  let previousAnchor = null;
  let foldCount = 0;

  const flush = (boundaryEnd) => {
    if (!group.length) return;
    const foldItems = group;
    group = [];
    const thoughts = foldItems.filter((item) => item.kind === 'reasoning').length;
    const toolItems = foldItems.filter((item) => item.kind === 'tool');
    const tools = toolItems.length;
    const failed = toolItems.filter((item) => item.status === 'failed').length;
    let prefix;
    if (foldCount === 0) {
      prefix = Number.isFinite(turn.created) ? 'Worked for ' + formatDuration(turn.finished - turn.created) : 'Worked';
    } else {
      const start = Number.isFinite(previousAnchor?.created) ? previousAnchor.created : null;
      prefix =
        start !== null && Number.isFinite(boundaryEnd)
          ? 'Continued for ' + formatDuration(Math.max(0, boundaryEnd - start))
          : 'Continued';
    }
    const parts = [];
    if (thoughts) parts.push(thoughts + (thoughts === 1 ? ' thought' : ' thoughts'));
    if (tools) parts.push(tools + (tools === 1 ? ' tool' : ' tools'));
    if (failed) parts.push(failed + ' failed');
    blocks.push({
      type: 'fold',
      id: 'fold:' + foldItems[0].id,
      items: foldItems,
      label: [prefix, ...parts].join(' · '),
      thoughts,
      tools,
      failed,
    });
    foldCount += 1;
  };

  for (const item of items) {
    const final = item.id === finalTextId;
    if (!final && isFoldable(item)) {
      group.push(item);
      continue;
    }
    if (final || isBoundary(item, finalTextId)) {
      const boundaryEnd = final ? turn.finished : Number.isFinite(item.created) ? item.created : null;
      flush(boundaryEnd);
      blocks.push({ type: 'item', item });
      if (!final) previousAnchor = item;
      continue;
    }
    flush(null);
    blocks.push({ type: 'item', item });
  }
  flush(turn.finished);
  return blocks;
}
