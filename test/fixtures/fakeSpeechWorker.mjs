process.on('message', (message) => {
  if (message.type === 'load') {
    if (message.modelPath === 'fail-load') {
      process.send({ type: 'reply', id: message.id, ok: false, error: 'fake load failed' });
      return;
    }
    process.send({ type: 'reply', id: message.id, ok: true });
    return;
  }
  if (message.type === 'transcribe') {
    if (message.pcm.length === 0) {
      process.stderr.write('fake crash output\n');
      process.exit(3);
    }
    process.send({
      type: 'reply',
      id: message.id,
      ok: true,
      result: `heard ${message.pcm.length}`,
    });
    return;
  }
  if (message.type === 'unload') {
    process.send({ type: 'reply', id: message.id, ok: true });
  }
});
process.on('disconnect', () => process.exit(0));
