import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

const DEFAULT_PROTOCOL_VERSION = '2025-11-25';
const MAX_BODY_BYTES = 1_000_000;
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;

const hashText = (value) => createHash('sha256').update(value).digest('hex');

export function mcpServerName(conversationId) {
  return 'golemcode-' + hashText(String(conversationId)).slice(0, 16);
}

function bearerToken(header) {
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() || null;
}

function normalizeToolResult(value) {
  if (value && typeof value === 'object' && Array.isArray(value.content)) return value;
  if (value === undefined) return { content: [] };
  return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] };
}

function jsonRpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

function sendJson(res, status, value, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(value));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        settled = true;
        reject(Object.assign(new Error('Request body too large.'), { status: 413 }));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

/**
 * Lightweight loopback MCP server + per-conversation credential registry.
 * Tools are intentionally empty for now; registerTool is the seam for adding
 * GolemCode tools later.
 */
export class McpService {
  constructor({ host = '127.0.0.1', port = 0, version = '0.1.0' } = {}) {
    this.host = host;
    this.requestedPort = port;
    this.version = version;
    this.tools = new Map();
    this.credentials = new Map();
    this.tokens = new Map();
    this.server = undefined;
    this.port = undefined;
    this.url = undefined;
    this.starting = undefined;
  }

  registerTool(tool) {
    if (!tool || typeof tool !== 'object') throw new Error('MCP tool must be an object.');
    const name = typeof tool.name === 'string' ? tool.name.trim() : '';
    if (!TOOL_NAME.test(name)) {
      throw new Error('MCP tool name must be 1-64 characters of letters, digits, underscores, or hyphens.');
    }
    if (typeof tool.description !== 'string' || !tool.description.trim()) {
      throw new Error('MCP tool requires a description.');
    }
    if (typeof tool.handle !== 'function') throw new Error('MCP tool requires a handle function.');
    if (tool.inputSchema !== undefined && (typeof tool.inputSchema !== 'object' || tool.inputSchema === null)) {
      throw new Error('MCP tool inputSchema must be an object.');
    }
    if (this.tools.has(name)) throw new Error('MCP tool already registered: ' + name);
    if (tool.available !== undefined && typeof tool.available !== 'function') {
      throw new Error('MCP tool available must be a function.');
    }
    this.tools.set(name, {
      name,
      description: tool.description,
      inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
      handle: tool.handle,
      ...(tool.available ? { available: tool.available } : {}),
    });
    return this;
  }

  toolsFor(scope) {
    return [...this.tools.values()]
      .filter((tool) => !tool.available || tool.available(scope))
      .map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
  }

  async start() {
    if (this.url) return this.url;
    if (this.starting) return this.starting;
    const server = createServer((req, res) => {
      this.handleRequest(req, res).catch((error) => {
        if (!res.headersSent) sendJson(res, 500, jsonRpcError(null, -32603, error?.message || 'Internal error.'));
        else res.end();
      });
    });
    this.server = server;
    this.starting = new Promise((resolve, reject) => {
      const onError = (error) => {
        this.server = undefined;
        this.starting = undefined;
        reject(error);
      };
      server.once('error', onError);
      server.listen(this.requestedPort, this.host, () => {
        server.off('error', onError);
        const address = server.address();
        this.port = typeof address === 'object' && address ? address.port : this.requestedPort;
        this.url = `http://${this.host}:${this.port}/mcp`;
        this.starting = undefined;
        resolve(this.url);
      });
    });
    return this.starting;
  }

  get endpoint() {
    return this.url;
  }

  async ensureCredential({ conversationId, rootChatId = conversationId, projectId = null, directory, role } = {}) {
    if (typeof conversationId !== 'string' || !conversationId) {
      throw new Error('MCP credential requires a conversation id.');
    }
    if (typeof directory !== 'string' || !directory) {
      throw new Error('MCP credential requires a workspace directory.');
    }
    const resolvedRole = role ?? (rootChatId === conversationId ? 'root' : 'agent');
    await this.start();
    const existing = this.credentials.get(conversationId);
    if (
      existing &&
      existing.scope.rootChatId === rootChatId &&
      existing.scope.projectId === projectId &&
      existing.scope.directory === directory &&
      existing.scope.role === resolvedRole
    ) {
      return this.configFor(existing);
    }
    if (existing) this.revoke(conversationId);
    const token = randomBytes(32).toString('base64url');
    const tokenHash = hashText(token);
    const scope = Object.freeze({
      conversationId,
      rootChatId,
      projectId,
      directory,
      role: resolvedRole,
    });
    const record = {
      scope,
      serverName: mcpServerName(conversationId),
      tokenHash,
      authorizationHeader: 'Bearer ' + token,
      directory,
    };
    this.credentials.set(conversationId, record);
    this.tokens.set(tokenHash, conversationId);
    return this.configFor(record);
  }

  configFor(record) {
    return {
      serverName: record.serverName,
      endpoint: this.url,
      authorizationHeader: record.authorizationHeader,
      directory: record.directory,
      scope: record.scope,
    };
  }

  resolveToken(token) {
    if (typeof token !== 'string' || !token) return undefined;
    const conversationId = this.tokens.get(hashText(token));
    if (!conversationId) return undefined;
    return this.credentials.get(conversationId)?.scope;
  }

  revoke(conversationId) {
    const record = this.credentials.get(conversationId);
    if (!record) return undefined;
    this.credentials.delete(conversationId);
    this.tokens.delete(record.tokenHash);
    return { serverName: record.serverName, directory: record.directory };
  }

  revokeAll() {
    this.credentials.clear();
    this.tokens.clear();
  }

  async close() {
    this.revokeAll();
    const server = this.server;
    this.server = undefined;
    this.url = undefined;
    this.port = undefined;
    this.starting = undefined;
    if (!server) return;
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }

  async handleRequest(req, res) {
    const pathname = new URL(req.url ?? '/', `http://${this.host}`).pathname;
    if (pathname !== '/mcp') {
      res.writeHead(404).end();
      return;
    }
    if (req.headers.origin !== undefined) {
      res.writeHead(403).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' }).end();
      return;
    }
    const token = bearerToken(req.headers.authorization);
    const scope = this.resolveToken(token);
    if (!scope) {
      sendJson(
        res,
        401,
        { error: 'invalid_mcp_credential', message: 'A valid GolemCode MCP credential is required.' },
        { 'www-authenticate': 'Bearer' },
      );
      return;
    }
    let raw;
    try {
      raw = await readBody(req);
    } catch (error) {
      res.writeHead(error.status ?? 400).end();
      return;
    }
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      sendJson(res, 400, jsonRpcError(null, -32700, 'Parse error.'));
      return;
    }
    const batch = Array.isArray(payload);
    const messages = batch ? payload : [payload];
    if (batch && messages.length === 0) {
      sendJson(res, 400, jsonRpcError(null, -32600, 'Invalid Request.'));
      return;
    }
    const responses = [];
    for (const message of messages) {
      const response = await this.dispatch(message, scope);
      if (response !== undefined) responses.push(response);
    }
    if (!responses.length) {
      res.writeHead(202).end();
      return;
    }
    sendJson(res, 200, batch ? responses : responses[0]);
  }

  async dispatch(message, scope) {
    if (
      !message ||
      typeof message !== 'object' ||
      Array.isArray(message) ||
      message.jsonrpc !== '2.0' ||
      typeof message.method !== 'string'
    ) {
      return jsonRpcError(
        message && typeof message === 'object' && !Array.isArray(message) ? message.id : null,
        -32600,
        'Invalid Request.',
      );
    }
    if (message.id === undefined) return undefined;
    const id = message.id;
    try {
      if (message.method === 'initialize') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion:
              typeof message.params?.protocolVersion === 'string'
                ? message.params.protocolVersion
                : DEFAULT_PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: { name: 'GolemCode', version: this.version },
          },
        };
      }
      if (message.method === 'ping') return { jsonrpc: '2.0', id, result: {} };
      if (message.method === 'tools/list') {
        return { jsonrpc: '2.0', id, result: { tools: this.toolsFor(scope) } };
      }
      if (message.method === 'tools/call') return await this.callTool(id, message.params, scope);
      return jsonRpcError(id, -32601, 'Method not found: ' + message.method);
    } catch (error) {
      return jsonRpcError(id, -32603, error?.message || 'Internal error.');
    }
  }

  async callTool(id, params, scope) {
    if (
      !params ||
      typeof params !== 'object' ||
      Array.isArray(params) ||
      typeof params.name !== 'string' ||
      !params.name
    ) {
      return jsonRpcError(id, -32602, 'Tool name is required.');
    }
    const args = params.arguments === undefined ? {} : params.arguments;
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return jsonRpcError(id, -32602, 'Tool arguments must be an object.');
    }
    const tool = this.tools.get(params.name);
    if (!tool || (tool.available && !tool.available(scope))) {
      return jsonRpcError(id, -32602, 'Unknown tool: ' + params.name);
    }
    try {
      const value = await tool.handle(args, scope);
      return { jsonrpc: '2.0', id, result: normalizeToolResult(value) };
    } catch (error) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: error?.message || 'Tool failed.' }],
          isError: true,
        },
      };
    }
  }
}
