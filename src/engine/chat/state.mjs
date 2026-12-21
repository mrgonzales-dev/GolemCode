import { randomUUID } from 'node:crypto';

export function blankChat(directory, projectId = null) {
  const now = Date.now();
  return {
    id: randomUUID(),
    projectId,
    directory,
    title: 'New chat',
    summary: '',
    summaryUpdated: null,
    updated: now,
    created: now,
    turns: [],
    queue: [],
    queueHeld: false,
  };
}
