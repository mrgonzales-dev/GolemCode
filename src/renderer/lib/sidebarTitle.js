export function chatRowStatus(chat) {
  if (chat?.busy) return 'working';
  if (chat?.titleRegenerating) return 'regenerating';
  return 'idle';
}

export function titleRegenerationAction(chat) {
  const regenerating = Boolean(chat?.titleRegenerating);
  const busy = Boolean(chat?.busy);
  return {
    disabled: regenerating || busy,
    ariaLabel: regenerating ? 'Regenerating title for ' + chat.title : 'Regenerate title for ' + chat.title,
    title: regenerating
      ? 'Regenerating title…'
      : busy
        ? 'Wait for this chat to finish before regenerating its title'
        : 'Regenerate title',
  };
}
