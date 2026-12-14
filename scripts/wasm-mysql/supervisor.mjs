#!/usr/bin/env node
/**
 * Supervises the WASM MySQL server: restarts it if the embedded engine aborts
 * (a corrupt table can trap inside WebAssembly, taking the process down), and
 * exits non-zero immediately if the port cannot be bound at all.
 *
 *   node scripts/wasm-mysql/supervisor.mjs --port 3306 --data .wasm-mysql/data
 */
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const portIndex = args.indexOf('--port');
const port = Number(portIndex >= 0 ? args[portIndex + 1] : process.env.PORT ?? 3306);
const quiet = args.includes('--quiet');

let child = null;
let stopping = false;
let restarts = 0;
const started = Date.now();

function log(...parts) {
  if (!quiet) console.log('[mysql-wasm:supervisor]', ...parts);
}

function probe(callback) {
  const socket = net.connect(port, '127.0.0.1');
  const done = (result) => { socket.removeAllListeners(); socket.destroy(); callback(result); };
  socket.setTimeout(1500);
  socket.once('connect', () => done('open'));
  socket.once('error', () => done('closed'));
  socket.once('timeout', () => done('timeout'));
}

function launch() {
  child = spawn(process.execPath, [path.join(here, 'main.mjs'), ...args], {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: process.env,
  });
  child.on('exit', (code, signal) => {
    child = null;
    if (stopping) process.exit(0);
    if (code === 0) return; // ordered shutdown
    restarts += 1;
    if (restarts > 25) {
      console.error('[mysql-wasm:supervisor] too many restarts, giving up');
      process.exit(1);
    }
    const wait = Math.min(5000, 250 * restarts);
    log(`server exited (${signal ?? code}); restarting in ${wait}ms`);
    setTimeout(launch, wait);
  });
}

process.on('SIGTERM', () => { stopping = true; child?.kill('SIGTERM'); });
process.on('SIGINT', () => { stopping = true; child?.kill('SIGINT'); });

// Fail fast if another process already owns the port (rather than restart-looping).
probe((state) => {
  if (state === 'open') {
    console.error(`[mysql-wasm:supervisor] port ${port} is already in use`);
    process.exit(2);
  }
  launch();
  log(`supervising mysql://root@0.0.0.0:${port} (pid ${started})`);
});
