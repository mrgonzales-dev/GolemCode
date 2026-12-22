import { PROVIDER_ERROR_CODES, providerError } from '../contracts.mjs';
import { codexCapabilities, codexModelCatalog, resolveCodexBinary } from './catalog.mjs';
import { CodexRpc } from './rpc.mjs';

const VERSION_PATTERN = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/;

export class CodexProvider {
  constructor({ binary, args, env, cwd, instanceId = 'codex', driver = 'codex', displayName = 'Codex', rpc } = {}) {
    this.binary = binary;
    this.args = args ?? ['app-server'];
    this.env = env ?? process.env;
    this.cwd = cwd;
    this.instanceId = instanceId;
    this.driver = driver;
    this.displayName = displayName;
    this.capabilities = codexCapabilities();
    this.injectedRpc = rpc ?? null;
    this.rpc = null;
    this.starting = null;
    this.version = null;
    this.codexHome = null;
  }

  bindRpc(rpc) {
    rpc.onNotification((method, params) => {
      if (this.rpc === rpc) this.handleNotification(method, params);
    });
    rpc.onRequest((method, params, id) => {
      if (this.rpc !== rpc) return Promise.resolve({ handled: false });
      return this.handleServerRequest(method, params, id);
    });
    rpc.onExit((error) => {
      if (this.rpc !== rpc) return;
      this.rpc = null;
      this.starting = null;
      this.version = null;
      this.codexHome = null;
      this.handleExit?.(error);
    });
  }

  handleNotification() {}

  handleServerRequest() {
    return Promise.resolve({ handled: false });
  }

  async launch(rpc) {
    await rpc.start();
    const info = await rpc.request(
      'initialize',
      {
        clientInfo: { name: 'GolemCode', title: 'GolemCode', version: '0.1.0' },
        capabilities: { experimentalApi: true },
      },
      { timeout: 20_000 },
    );
    rpc.notify('initialized');
    const match = VERSION_PATTERN.exec(String(info?.userAgent ?? ''));
    this.version = match ? match[1] : null;
    this.codexHome = typeof info?.codexHome === 'string' ? info.codexHome : null;
    return { version: this.version, codexHome: this.codexHome };
  }

  start() {
    if (this.starting) return this.starting;
    const binary = resolveCodexBinary({ binary: this.binary, env: this.env });
    const rpc = this.injectedRpc ?? new CodexRpc({ binary, args: this.args, env: this.env, cwd: this.cwd });
    this.rpc = rpc;
    this.bindRpc(rpc);
    this.starting = this.launch(rpc).catch((error) => {
      if (this.rpc === rpc) this.close();
      throw error;
    });
    return this.starting;
  }

  async catalog() {
    await this.start();
    const account = await this.rpc.request('account/read', { refreshToken: false }, { timeout: 15_000 });
    if (!account?.account) {
      throw providerError(
        PROVIDER_ERROR_CODES.AUTH_REQUIRED,
        'Codex is not signed in. Run `codex login` and refresh models.',
      );
    }
    const models = [];
    let cursor;
    do {
      const response = await this.rpc.request(
        'model/list',
        cursor ? { includeHidden: false, cursor } : { includeHidden: false },
        { timeout: 15_000 },
      );
      if (Array.isArray(response?.data)) models.push(...response.data);
      cursor = response?.nextCursor ?? null;
    } while (cursor);
    return {
      instanceId: this.instanceId,
      driver: this.driver,
      displayName: this.displayName,
      version: this.version,
      status: 'ready',
      models: codexModelCatalog(models, { instanceId: this.instanceId, driver: this.driver }),
      capabilities: this.capabilities,
    };
  }

  close() {
    const rpc = this.rpc;
    this.rpc = null;
    this.starting = null;
    this.version = null;
    this.codexHome = null;
    if (rpc) rpc.close();
  }
}
