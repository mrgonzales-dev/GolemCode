export function chatRowStatus(chat) {
  if (chat?.busy) return 'working';
  if (chat?.titleRegenerating) return 'regenerating';
  return 'idle';
}

export function titleRegenerationAction(chat) {
  const regenerating = Boolean(chat?.titleRegenerating);
  return {
    disabled: regenerating,
    ariaLabel: regenerating ? 'Regenerating title for ' + chat.title : 'Regenerate title for ' + chat.title,
    title: regenerating ? 'Regenerating title…' : 'Regenerate title',
  };
}
