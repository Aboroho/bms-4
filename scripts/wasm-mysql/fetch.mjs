#!/usr/bin/env node
/**
 * Installs the embedded MariaDB (WebAssembly) engine into `vendor/mariadb-wasm`.
 *
 * 1. If a prebuilt release asset is published (MARIA_DB_WASM_URL or a GitHub
 *    release of this repository), download and unpack it.
 * 2. Otherwise build it from source with `build.sh` (needs emsdk + cmake and
 *    several minutes; produces a ~10 MB wasm binary with the mysql_* C API).
 *
 * Either way the result is `vendor/mariadb-wasm/dist/mariadb.{js,wasm}`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const target = process.env.MARIA_DB_WASM_DIR ?? path.join(root, 'vendor', 'mariadb-wasm');
const dist = path.join(target, 'dist', 'mariadb.js');

if (fs.existsSync(dist)) {
  console.log(`[wasm-mysql] engine already present at ${dist}`);
  process.exit(0);
}

const url = process.env.MARIA_DB_WASM_URL;
if (url) {
  console.log(`[wasm-mysql] downloading ${url}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`download failed: ${response.status} ${response.statusText}`);
  const archive = path.join(target, '..', 'mariadb-wasm.tar.gz');
  fs.mkdirSync(path.dirname(archive), { recursive: true });
  fs.writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
  fs.mkdirSync(target, { recursive: true });
  execFileSync('tar', ['-xzf', archive, '-C', target, '--strip-components=1']);
  fs.rmSync(archive, { force: true });
  if (!fs.existsSync(dist)) throw new Error(`archive did not contain dist/mariadb.js`);
  console.log(`[wasm-mysql] installed ${dist}`);
  process.exit(0);
}

// Build from source.
const sourceDir = process.env.MARIA_DB_WASM_SRC;
if (!sourceDir || !fs.existsSync(path.join(sourceDir, 'build.sh'))) {
  console.error(
    '[wasm-mysql] no prebuilt engine available.\n' +
    'Set MARIA_DB_WASM_URL to a release archive, or MARIA_DB_WASM_SRC to a\n' +
    'mariadb-wasm checkout, then rerun `npm run db:wasm:fetch`.',
  );
  process.exit(1);
}
console.log(`[wasm-mysql] building from ${sourceDir} (this takes several minutes)`);
execFileSync('bash', [path.join(sourceDir, 'build.sh')], { stdio: 'inherit', cwd: sourceDir });
for (const file of ['mariadb.js', 'mariadb.wasm']) {
  const from = path.join(sourceDir, 'dist', file);
  if (!fs.existsSync(from)) throw new Error(`build did not produce ${from}`);
  fs.mkdirSync(path.dirname(dist), { recursive: true });
  fs.copyFileSync(from, path.join(target, 'dist', file));
}
console.log(`[wasm-mysql] installed ${dist}`);
