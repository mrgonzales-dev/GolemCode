import { spawn } from 'node:child_process';
import electron from 'electron';

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const processArgs = ['.', ...process.argv.slice(2)];
const desktop = spawn(electron, processArgs, { env, stdio: 'inherit' });
desktop.on('error', (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
desktop.on('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
