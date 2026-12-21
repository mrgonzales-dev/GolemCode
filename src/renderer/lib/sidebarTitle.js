export function chatRowStatus(chat) {
  if (chat?.busy) return 'working';
  if (chat?.summaryRegenerating) return 'regenerating';
  return 'idle';
}

export function threadSummaryAction(chat) {
  const updating = Boolean(chat?.summaryRegenerating);
  return {
    disabled: updating,
    ariaLabel: updating ? 'Updating thread summary for ' + chat.title : 'Update thread summary for ' + chat.title,
    title: updating ? 'Updating thread summary…' : 'Update thread summary',
  };
}
