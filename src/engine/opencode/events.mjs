export async function readEvents(body, onEvent, onChunk = () => {}) {
  let line = '';
  let data = [];
  for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
    onChunk();
    line += chunk;
    if (line.length > 8_000_000) throw new Error('OpenCode sent an oversized event.');
    let newline;
    while ((newline = line.indexOf('\n')) !== -1) {
      const field = line.slice(0, newline).replace(/\r$/, '');
      line = line.slice(newline + 1);
      if (field.startsWith('data:')) data.push(field.slice(5).replace(/^ /, ''));
      if (field === '' && data.length) {
        let event;
        try {
          event = JSON.parse(data.join('\n'));
        } catch {
          /* Skip invalid frames. */
        }
        data = [];
        if (event?.type) onEvent(event);
      }
    }
  }
}
