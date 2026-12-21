import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import {
  OpenCode,
  supportsBackgroundCompaction,
  withoutBackgroundCompaction,
} from '../src/engine/providers/opencode/index.mjs';

async function serve(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      handler(req, res, body);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const adapter = new OpenCode('/nonexistent-opencode');
  adapter.url = `http://127.0.0.1:${server.address().port}`;
  adapter.authorization = 'Basic dGVzdA==';
  adapter.start = async () => 'v2.test';
  return {
    adapter,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(resolve);
      }),
  };
}

const json = (res, status, value) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
};

const waitFor = (predicate, timeout, message) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      clearInterval(poll);
      reject(new Error(message));
    }, timeout);
    const poll = setInterval(() => {
      if (predicate()) {
        clearTimeout(timer);
        clearInterval(poll);
        resolve();
      }
    }, 25);
  });

test('setPermissions patches the session with rules and auth', async () => {
  const { adapter, requests, close } = await serve((req, res) => {
    assert.equal(req.method, 'PATCH');
    assert.equal(req.url, '/api/session/ses_1');
    res.writeHead(204).end();
  });
  const rules = [{ action: '*', resource: '*', effect: 'allow' }];
  assert.equal(await adapter.setPermissions('ses_1', rules), undefined);
  assert.equal(requests[0].headers.authorization, 'Basic dGVzdA==');
  assert.equal(requests[0].headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(requests[0].body), { permissions: rules });
  await close();
});

test('session action paths match the OpenCode API', async () => {
  const { adapter, requests, close } = await serve((req, res) => json(res, 200, { data: {} }));
  await adapter.select('ses_1', { providerID: 'p', id: 'm' });
  await adapter.prompt('ses_1', { text: 'hi' });
  await adapter.stop('ses_1');
  await adapter.reply('ses_1', 'permission', 'req_1', 'once');
  await adapter.reply('ses_1', 'form', 'frm_1', { field: 'a' });
  await adapter.reply('ses_1', 'form', 'frm_2', null);
  const calls = requests.map((r) => `${r.method} ${r.url}`);
  assert.deepEqual(calls, [
    'POST /api/session/ses_1/model',
    'POST /api/session/ses_1/prompt',
    'POST /api/session/ses_1/interrupt',
    'POST /api/session/ses_1/permission/req_1/reply',
    'POST /api/session/ses_1/form/frm_1/reply',
    'DELETE /api/session/ses_1/form/frm_2',
  ]);
  assert.deepEqual(JSON.parse(requests[3].body), { decision: 'once' });
  assert.deepEqual(JSON.parse(requests[4].body), { answer: { field: 'a' } });
  await close();
});

test('fork and remove session actions match the OpenCode API', async (t) => {
  let forkResponse = { data: { id: 'ses_child' } };
  const { adapter, requests, close } = await serve((req, res) => {
    if (req.method === 'DELETE') {
      res.writeHead(204).end();
      return;
    }
    json(res, 200, forkResponse);
  });
  t.after(close);
  assert.equal(await adapter.fork('ses_1'), 'ses_child');
  assert.equal(await adapter.fork('ses_1', { before: 'msg_2' }), 'ses_child');
  assert.equal(await adapter.remove('ses_1'), undefined);
  const calls = requests.map((request) => [request.method, request.url, request.body && JSON.parse(request.body)]);
  assert.deepEqual(calls, [
    ['POST', '/api/session/ses_1/fork', {}],
    ['POST', '/api/session/ses_1/fork', { before: 'msg_2' }],
    ['DELETE', '/api/session/ses_1', ''],
  ]);
  forkResponse = { data: {} };
  await assert.rejects(adapter.fork('ses_1'), /did not return a forked session/);
});

test('generateText runs a temporary denied session on the given model and collects its reply', async (t) => {
  let streamRes;
  const createdId = 'ses_summary';
  const { adapter, requests, close } = await serve((req, res) => {
    if (req.method === 'GET' && req.url === '/api/event') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write(`data: ${JSON.stringify({ type: 'server.connected' })}\n\n`);
      streamRes = res;
      return;
    }
    if (req.method === 'POST' && req.url === '/api/session') {
      return json(res, 200, { data: { id: createdId } });
    }
    if (req.method === 'POST' && req.url === `/api/session/${createdId}/prompt`) {
      json(res, 200, { data: { id: 'msg_1' } });
      streamRes.write(
        `data: ${JSON.stringify({
          type: 'session.text.ended',
          data: { sessionID: createdId, assistantMessageID: 'm1', ordinal: 0, text: 'The user is fixing login.' },
        })}\n\n`,
      );
      streamRes.write(
        `data: ${JSON.stringify({ type: 'session.execution.succeeded', data: { sessionID: createdId } })}\n\n`,
      );
      return;
    }
    if (req.method === 'DELETE' && req.url === `/api/session/${createdId}`) {
      res.writeHead(204).end();
    }
  });
  t.after(close);
  const model = { providerID: 'p', id: 'm', variant: 'high' };
  assert.equal(
    await adapter.generateText({ directory: '/work', model, prompt: 'What is the user doing here?' }),
    'The user is fixing login.',
  );
  const create = JSON.parse(
    requests.find((request) => request.method === 'POST' && request.url === '/api/session').body,
  );
  assert.deepEqual(create, {
    location: { directory: '/work' },
    model,
    permissions: [{ action: '*', resource: '*', effect: 'deny' }],
  });
  assert.deepEqual(JSON.parse(requests.find((request) => request.url === `/api/session/${createdId}/prompt`).body), {
    text: 'What is the user doing here?',
  });
  assert.ok(requests.some((request) => request.method === 'DELETE' && request.url === `/api/session/${createdId}`));
});

test('generateText rejects failed or timed-out generations and still removes the session', async (t) => {
  const createdId = 'ses_summary_fail';
  let streamRes;
  let mode = 'fail';
  const { adapter, requests, close } = await serve((req, res) => {
    if (req.method === 'GET' && req.url === '/api/event') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ type: 'server.connected' })}\n\n`);
      streamRes = res;
      return;
    }
    if (req.method === 'POST' && req.url === '/api/session') {
      return json(res, 200, { data: { id: createdId } });
    }
    if (req.method === 'POST' && req.url === `/api/session/${createdId}/prompt`) {
      json(res, 200, { data: { id: 'msg_1' } });
      if (mode === 'fail') {
        streamRes.write(
          `data: ${JSON.stringify({
            type: 'session.execution.failed',
            data: { sessionID: createdId, error: { message: 'usage limit reached' } },
          })}\n\n`,
        );
      }
      return;
    }
    if (req.method === 'DELETE' && req.url === `/api/session/${createdId}`) res.writeHead(204).end();
  });
  t.after(close);
  const model = { providerID: 'p', id: 'm' };
  await assert.rejects(adapter.generateText({ directory: '/work', model, prompt: 'Summarize' }), /usage limit reached/);
  mode = 'timeout';
  await assert.rejects(
    adapter.generateText({ directory: '/work', model, prompt: 'Summarize', timeoutMs: 40 }),
    /did not reply in time/,
  );
  assert.equal(
    requests.filter((request) => request.method === 'DELETE' && request.url === `/api/session/${createdId}`).length,
    2,
  );
});

test('active reports whether the session id is running', async () => {
  const { adapter, close } = await serve((req, res) => json(res, 200, { ses_1: {}, other: {} }));
  assert.equal(await adapter.active('ses_1'), true);
  assert.equal(await adapter.active('ses_missing'), false);
  await close();
});

test('request surfaces the HTTP status on failure', async () => {
  const { adapter, close } = await serve((req, res) => json(res, 500, { error: 'boom' }));
  await assert.rejects(adapter.request('/api/info'), (error) => error.status === 500);
  await close();
});

const sse = (res, events) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const event of events) res.write(`data: ${JSON.stringify(event)}\n\n`);
};

test('connectEvents reconnects after a mid-stream drop and keeps delivering', async () => {
  let connections = 0;
  const { adapter, close } = await serve((req, res) => {
    connections += 1;
    if (connections === 1) {
      sse(res, [{ type: 'server.connected' }, { type: 'session.text.delta', delta: 'first' }]);
      setTimeout(() => res.socket.destroy(), 80);
      return;
    }
    sse(res, [{ type: 'server.connected' }, { type: 'session.text.delta', delta: 'second' }]);
  });
  const events = [];
  const lost = [];
  const stream = await adapter.connectEvents(
    (event) => events.push(event),
    (error) => lost.push(error),
  );
  try {
    await waitFor(() => events.some((event) => event.delta === 'second'), 8000, 'timed out waiting for reconnect');
    assert.ok(connections >= 2, `expected reconnect, saw ${connections} connection(s)`);
    assert.deepEqual(
      events.filter((event) => event.delta).map((event) => event.delta),
      ['first', 'second'],
    );
    assert.equal(lost.length, 0);
  } finally {
    stream.close();
    await close();
  }
});

test('connectEvents reports onLost once when reconnects are exhausted', async () => {
  let connections = 0;
  const { adapter, close } = await serve((req, res) => {
    connections += 1;
    sse(res, [{ type: 'server.connected' }]);
    setTimeout(() => res.socket.destroy(), 30);
  });
  const lost = [];
  const stream = await adapter.connectEvents(
    () => {},
    (error) => lost.push(error),
  );
  try {
    await waitFor(() => lost.length > 0, 15000, 'onLost never fired');
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(lost.length, 1);
    assert.ok(connections >= 2, `expected retry attempts, saw ${connections}`);
  } finally {
    stream.close();
    await close();
  }
});

test('session returns the session record', async () => {
  const { adapter, requests, close } = await serve((req, res) =>
    json(res, 200, { data: { id: 'ses_1', parentID: 'parent' } }),
  );
  const info = await adapter.session('ses_1');
  assert.equal(requests[0].method, 'GET');
  assert.equal(requests[0].url, '/api/session/ses_1');
  assert.equal(info.parentID, 'parent');
  await close();
});

test('compact queues the native operation with the provided message ID', async (t) => {
  const { adapter, requests, close } = await serve((_req, res) => json(res, 200, { data: { id: 'msg_test' } }));
  t.after(close);
  assert.equal((await adapter.compact('ses_1', 'msg_test')).data.id, 'msg_test');
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].url, '/api/session/ses_1/compact');
  assert.deepEqual(JSON.parse(requests[0].body), { id: 'msg_test' });
});

test('MCP server registration uses the OpenCode experimental endpoint', async (t) => {
  let deleteStatus = 204;
  const { adapter, requests, close } = await serve((req, res) => {
    if (req.method === 'DELETE') {
      res.writeHead(deleteStatus).end();
      return;
    }
    json(res, 200, { data: {} });
  });
  t.after(close);
  const config = {
    name: 'golemcode-abcdef0123456789',
    directory: '/work/my project',
    url: 'http://127.0.0.1:1234/mcp',
    headers: { Authorization: 'Bearer secret-token' },
  };
  assert.equal(await adapter.ensureMcpServer(config), undefined);
  assert.equal(requests[0].method, 'PUT');
  assert.equal(
    requests[0].url,
    '/api/experimental/mcp/golemcode-abcdef0123456789?location%5Bdirectory%5D=%2Fwork%2Fmy%20project',
  );
  assert.equal(requests[0].headers.authorization, 'Basic dGVzdA==');
  assert.deepEqual(JSON.parse(requests[0].body), {
    config: {
      type: 'remote',
      url: config.url,
      headers: config.headers,
      protocol: 'legacy',
      oauth: false,
    },
  });

  assert.equal(await adapter.removeMcpServer(config), undefined);
  assert.equal(requests[1].method, 'DELETE');
  assert.equal(requests[1].url, requests[0].url);

  deleteStatus = 404;
  assert.equal(await adapter.removeMcpServer(config), undefined);

  deleteStatus = 500;
  await assert.rejects(adapter.removeMcpServer(config), (error) => error.status === 500);
});

test('background compaction is configurable on OpenCode 2.3.1 and later', () => {
  assert.equal(supportsBackgroundCompaction('v2.3.0'), false);
  assert.equal(supportsBackgroundCompaction('2.3.1'), true);
  assert.equal(supportsBackgroundCompaction('2.6.4'), true);
  assert.equal(supportsBackgroundCompaction('opencode v2.6.4'), true);
  const config = { model: 'some/model', compaction: { auto: false, keep: { tokens: 1200 } } };
  assert.deepEqual(JSON.parse(withoutBackgroundCompaction(JSON.stringify(config))), {
    ...config,
    compaction: { ...config.compaction, background: false },
  });
  assert.equal(withoutBackgroundCompaction('{ env:unresolved }'), undefined);
});

test('steer posts a delivery:steer prompt with the caller inbox id', async () => {
  const { adapter, requests, close } = await serve((req, res) => json(res, 200, { data: { id: 'msg_steer_1' } }));
  const result = await adapter.steer('ses_1', 'msg_steer_1', { text: 'change course', files: [] });
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].url, '/api/session/ses_1/prompt');
  assert.deepEqual(JSON.parse(requests[0].body), {
    text: 'change course',
    files: [],
    id: 'msg_steer_1',
    delivery: 'steer',
  });
  assert.equal(result.data.id, 'msg_steer_1');
  await close();
});

test('cancelInbox deletes the queued inbox entry', async () => {
  const { adapter, requests, close } = await serve((req, res) => res.writeHead(204).end());
  await adapter.cancelInbox('ses_1', 'msg_steer_1');
  assert.equal(requests[0].method, 'DELETE');
  assert.equal(requests[0].url, '/api/session/ses_1/inbox/msg_steer_1');
  await close();
});

test('generateText runs a temporary denied session on the given model and collects its reply', async (t) => {
  let streamRes;
  const createdId = 'ses_title';
  const { adapter, requests, close } = await serve((req, res) => {
    if (req.method === 'GET' && req.url === '/api/event') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write(`data: ${JSON.stringify({ type: 'server.connected' })}\n\n`);
      streamRes = res;
      return;
    }
    if (req.method === 'POST' && req.url === '/api/session') {
      return json(res, 200, { data: { id: createdId } });
    }
    if (req.method === 'POST' && req.url === `/api/session/${createdId}/prompt`) {
      json(res, 200, { data: { id: 'msg_1' } });
      streamRes.write(
        `data: ${JSON.stringify({
          type: 'session.text.ended',
          data: { sessionID: createdId, assistantMessageID: 'm1', ordinal: 0, text: 'Fix login retry' },
        })}\n\n`,
      );
      streamRes.write(
        `data: ${JSON.stringify({ type: 'session.execution.succeeded', data: { sessionID: createdId } })}\n\n`,
      );
      return;
    }
    if (req.method === 'DELETE' && req.url === `/api/session/${createdId}`) {
      res.writeHead(204).end();
    }
  });
  t.after(close);
  const model = { providerID: 'p', id: 'm', variant: 'high' };
  assert.equal(await adapter.generateText({ directory: '/work', model, prompt: 'Name this chat' }), 'Fix login retry');
  const create = JSON.parse(requests.find((r) => r.method === 'POST' && r.url === '/api/session').body);
  assert.deepEqual(create, {
    location: { directory: '/work' },
    model,
    permissions: [{ action: '*', resource: '*', effect: 'deny' }],
  });
  assert.deepEqual(JSON.parse(requests.find((r) => r.url === `/api/session/${createdId}/prompt`).body), {
    text: 'Name this chat',
  });
  assert.ok(requests.some((r) => r.method === 'DELETE' && r.url === `/api/session/${createdId}`));
});

test('generateText rejects failed or timed-out generations and still removes the session', async (t) => {
  const createdId = 'ses_title_fail';
  let streamRes;
  let mode = 'fail';
  const { adapter, requests, close } = await serve((req, res) => {
    if (req.method === 'GET' && req.url === '/api/event') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ type: 'server.connected' })}\n\n`);
      streamRes = res;
      return;
    }
    if (req.method === 'POST' && req.url === '/api/session') {
      return json(res, 200, { data: { id: createdId } });
    }
    if (req.method === 'POST' && req.url === `/api/session/${createdId}/prompt`) {
      json(res, 200, { data: { id: 'msg_1' } });
      if (mode === 'fail') {
        streamRes.write(
          `data: ${JSON.stringify({
            type: 'session.execution.failed',
            data: { sessionID: createdId, error: { message: 'usage limit reached' } },
          })}\n\n`,
        );
      }
      return;
    }
    if (req.method === 'DELETE' && req.url === `/api/session/${createdId}`) res.writeHead(204).end();
  });
  t.after(close);
  const model = { providerID: 'p', id: 'm' };
  await assert.rejects(adapter.generateText({ directory: '/work', model, prompt: 'Name' }), /usage limit reached/);
  mode = 'timeout';
  await assert.rejects(
    adapter.generateText({ directory: '/work', model, prompt: 'Name', timeoutMs: 40 }),
    /did not reply in time/,
  );
  assert.equal(requests.filter((r) => r.method === 'DELETE' && r.url === `/api/session/${createdId}`).length, 2);
});
