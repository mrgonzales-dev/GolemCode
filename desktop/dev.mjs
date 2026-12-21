import { spawn } from 'node:child_process';
import electron from 'electron';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = process.env.GOLEMCODE_DEV_PORT ?? '5199';
const env = { ...process.env, GOLEMCODE_DEV_URL: `http://localhost:${port}` };
delete env.ELECTRON_RUN_AS_NODE;

const vite = spawn(join(root, 'node_modules', '.bin', 'vite'), ['--port', port, '--strictPort'], {
  cwd: root,
  env,
  stdio: 'inherit',
});
const debugArgs = process.env.GOLEMCODE_DEV_DEBUG_PORT
  ? [`--remote-debugging-port=${process.env.GOLEMCODE_DEV_DEBUG_PORT}`]
  : [];
const desktop = spawn(electron, ['.', ...debugArgs], { cwd: root, env, stdio: 'inherit' });

let exiting = false;
const shutdown = (code) => {
  if (exiting) return;
  exiting = true;
  vite.kill();
  desktop.kill();
  process.exitCode = code ?? 0;
};
desktop.on('exit', (code, signal) => shutdown(code ?? (signal ? 1 : 0)));
vite.on('exit', (code) => {
  if (code && !exiting) shutdown(code);
});
process.on('SIGINT', () => {
  desktop.kill();
  shutdown(0);
});
