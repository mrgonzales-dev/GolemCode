import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Chat, prepareAttachments, permissionRules } from '../desktop/chat.mjs';
import { readEvents, modelCatalog } from '../desktop/opencode.mjs';

test('SSE handles CRLF, comments and a Unicode character split across network reads', async () => {
  const bytes = Buffer.from(': comment\r\ndata: {"type":"connected",\r\ndata: "text":"café"}\r\n\r\n');
  const stream = ReadableStream.from([...bytes].map(byte => Uint8Array.of(byte)));
  const events = [];
  await readEvents(stream, event => events.push(event));
  assert.deepEqual(events, [{ type: 'connected', text: 'café' }]);
});

test('catalog keeps provider identity and strips settings', () => {
  const data = ['one', 'two', 'ollama'].map(providerID => ({
    id: 'same', name: 'Same', providerID, enabled: true, settings: { apiKey: 'secret' },
    variants: [{ id: 'high', settings: {} }], capabilities: { input: ['text', 'image'] }
  }));
  const result = modelCatalog(data, [{ id: 'two', name: 'Two' }], data[1]);
  assert.deepEqual(result.map(model => [model.providerID, model.isDefault]), [['two', true], ['one', false]]);
  assert.equal(result[0].providerName, 'Two');
  assert.deepEqual(result[0].variants, ['high']);
  assert.equal(JSON.stringify(result).includes('secret'), false);
});

test('attachments support files alone and enforce image capability and UTF-8', () => {
  const text = { name: 'notes.txt', bytes: new TextEncoder().encode('hello') };
  assert.match(prepareAttachments([text], false).context, /hello/);
  const image = { name: 'image.png', bytes: Buffer.from([137,80,78,71,13,10,26,10]) };
  assert.throws(() => prepareAttachments([image], false), /does not accept images/);
  assert.match(prepareAttachments([image], true).files[0].uri, /^data:image\/png;base64,/);
  assert.throws(() => prepareAttachments([{ name: 'binary', bytes: Uint8Array.of(255) }], false), /UTF-8/);
});

test('turns route events, preserve receipts, and restore sessions from records', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'golemcode-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'records.json');
  const model = { providerID: 'test', id: 'demo', variants: ['high'] };
  const requests = [];
  let listener;
  let shouldReject = false;
  const adapter = {
    async catalog() { return { version: '2.6.4', models: [model] }; },
    async connectEvents(fn) { listener = fn; return { close() {} }; },
    async create() { return 'native'; },
    async select() {},
    async setPermissions(...args) { requests.push(['permissions', ...args]); },
    async active() { return false; },
    async prompt(session, payload) {
      if (shouldReject) throw new Error('Provider rejected the prompt');
      requests.push([session, payload]);
    },
    async reply(...args) { requests.push(args); },
    async stop() {}
  };
  const chat = new Chat(adapter, path, dir);
  const event = (type, data, id = crypto.randomUUID(), created) =>
    listener({ type, id, created, data: { sessionID: 'native', ...data } });
  await chat.init();
  await chat.refresh();
  shouldReject = true;
  await assert.rejects(chat.send({ text: 'keep this', model }), /rejected/);
  assert.equal(chat.snapshot().current.turns.length, 0);
  shouldReject = false;
  await chat.send({ text: 'hello', model, attachments: [] });
  event('session.execution.started', {});
  event('session.text.delta', { sessionID: 'other', delta: 'wrong' });
  event('session.reasoning.delta', { delta: 'private reasoning' });
  event('session.text.delta', { assistantMessageID: 'a', ordinal: 0, delta: 'he' }, 'repeat');
  event('session.text.delta', { assistantMessageID: 'a', ordinal: 0, delta: 'he' }, 'repeat');
  assert.equal(chat.snapshot().current.turns[0].items[0].text, 'he');
  event('session.reasoning.started', { assistantMessageID: 'r', ordinal: 0 }, 'rs', 1000);
  event('session.reasoning.delta', { assistantMessageID: 'r', ordinal: 0, delta: 'thinking ' }, 'rd1', 1100);
  event('session.reasoning.delta', { assistantMessageID: 'r', ordinal: 0, delta: 'hard' }, 'rd2', 1200);
  event('session.reasoning.ended', { assistantMessageID: 'r', ordinal: 0, text: 'thinking hard' }, 're', 2500);
  const thought = chat.snapshot().current.turns[0].items[1];
  assert.equal(thought.kind, 'reasoning');
  assert.equal(thought.text, 'thinking hard');
  assert.equal(thought.status, 'completed');
  assert.equal(thought.created, 1000);
  assert.equal(thought.finished, 2500);
  event('permission.asked', { id: 'p', action: 'shell', resources: ['echo hello'] });
  await chat.reply({ id: 'p', decision: 'once' });
  assert.deepEqual(requests.at(-1), ['native', 'permission', 'p', 'once']);
  event('form.created', { form: { id: 'f', sessionID: 'native', fields: [{ key: 'q', type: 'string' }] } });
  await chat.reply({ id: 'f', answer: { q: 'yes' } });
  assert.deepEqual(requests.at(-1), ['native', 'form', 'f', { q: 'yes' }]);
  event('session.text.ended', { assistantMessageID: 'a', ordinal: 0, text: 'hello' });
  event('session.execution.succeeded', {});
  await chat.saved;
  const restored = new Chat(adapter, path, dir);
  await restored.init();
  assert.equal(restored.snapshot().current.session, 'native');
  assert.equal(restored.snapshot().current.turns[0].items[0].text, 'hello');
  assert.equal(restored.snapshot().current.turns[0].items[1].text, 'thinking hard');
  assert.equal(restored.snapshot().current.turns[0].status, 'completed');
  assert.doesNotMatch(await readFile(path, 'utf8'), /private reasoning|wrong/);
  await restored.refresh();
  await restored.setPermission('full-access');
  assert.equal(restored.snapshot().current.permission, 'full-access');
  assert.deepEqual(permissionRules('full-access').at(-1), { action: 'question', resource: '*', effect: 'deny' });
  assert.equal(permissionRules('bogus'), permissionRules('supervised'));
  assert.equal(permissionRules('auto'), permissionRules('full-access'));
  await restored.send({ text: 'again', model });
  assert.equal(requests.at(-1)[0], 'native');
  assert.deepEqual(requests.at(-2), ['permissions', 'native', permissionRules('full-access')]);
  await restored.stop();
  assert.equal(restored.snapshot().current.turns.at(-1).status, 'stopped');
});
