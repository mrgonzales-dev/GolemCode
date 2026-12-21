import { randomUUID } from 'node:crypto';

export function blankChat(directory, projectId = null) {
  return {
    id: randomUUID(),
    projectId,
    directory,
    title: 'New chat',
    updated: Date.now(),
    turns: [],
    queue: [],
    queueHeld: false,
  };
}
