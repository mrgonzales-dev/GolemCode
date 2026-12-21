export const QUEUE_VISIBLE_ROWS = 3;

export function visibleQueuedItems(queue, expanded) {
  if (expanded || queue.length <= QUEUE_VISIBLE_ROWS) return { items: queue, hidden: 0 };
  const items = queue.slice(0, QUEUE_VISIBLE_ROWS - 1);
  return { items, hidden: queue.length - items.length };
}

export function steerMarker(item) {
  if (item.status === 'pending') {
    return {
      label: 'Steer · waiting to be read',
      title: 'Waiting for the agent to read this. It reads steers between steps, after a running command finishes.',
    };
  }
  if (item.status === 'cancelled') {
    return { label: 'Steer · not delivered', title: 'This steer was not delivered to the turn.' };
  }
  return {
    label: 'Steer',
    title: item.promoted ? 'Originally queued, then promoted to steer the active turn' : 'Steered the active turn',
  };
}
