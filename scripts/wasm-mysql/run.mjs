#!/usr/bin/env node
/**
 * Entry point that makes the embedded MariaDB (WebAssembly) build importable.
 *
 * `mariadb-wasm` is not published to npm, so the build is vendored under
 * `vendor/mariadb-wasm/` (see README-mysql-wasm.md). Its ESM bundle imports
 * `./mariadb.wasm`; Node only hands `.wasm` to the WebAssembly loader when the
 * import is flagged, so this installs a tiny resolve hook that appends a query
 * string to `.wasm` specifiers, then runs the server.
 *
 *   node scripts/wasm-mysql/run.mjs --port 3306
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const vendored = process.env.MARIA_DB_WASM_DIR ?? path.join(here, '..', '..', 'vendor', 'mariadb-wasm');

if (!fs.existsSync(path.join(vendored, 'dist', 'mariadb.js'))) {
  console.error(
    `[mysql-wasm] engine not found at ${vendored}/dist/mariadb.js\n` +
    'Run `npm run db:wasm:fetch` to install a prebuilt engine.',
  );
  process.exit(1);
}

const hookPath = path.join(here, 'wasm-resolve.mjs');
fs.writeFileSync(hookPath, `export async function resolve(specifier, context, next) {
  // Appending a query marks the import so Node's loader treats it as WebAssembly.
  return next(specifier.endsWith('.wasm') ? \`\${specifier}?module\` : specifier, context);
}
`, 'utf8');

const child = spawn(process.execPath, [
  '--experimental-wasm-modules',
  '--import', pathToFileURL(hookPath).href,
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
