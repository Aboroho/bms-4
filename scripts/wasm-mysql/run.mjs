#!/usr/bin/env node
/**
 * Starts the offline MariaDB (WebAssembly) wire server.
 *
 * `mariadb-wasm` is vendored under `vendor/mariadb-wasm/`. Its Emscripten
 * bundle is UMD/CommonJS and loads the adjacent `.wasm` file through Node's
 * filesystem APIs; `engine.mjs` loads it explicitly with `createRequire`.
 * No custom WebAssembly module loader is needed.
 *
 *   node scripts/wasm-mysql/run.mjs --port 3306
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const vendored = process.env.MARIA_DB_WASM_DIR ?? path.join(here, '..', '..', 'vendor', 'mariadb-wasm');

if (!fs.existsSync(path.join(vendored, 'dist', 'mariadb.js'))) {
  console.error(
    `[mysql-wasm] engine not found at ${vendored}/dist/mariadb.js\n` +
    'Run `npm run db:wasm:fetch` to install a prebuilt engine.',
  );
  process.exit(1);
}

const child = spawn(process.execPath, [
  path.join(here, 'main.mjs'),
  ...process.argv.slice(2),
], {
  stdio: 'inherit',
  env: { ...process.env, MARIA_DB_WASM_DIR: vendored },
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => child.kill(signal));
}
child.on('exit', (code, signal) => {
  process.exit(signal ? 1 : code ?? 0);
});
