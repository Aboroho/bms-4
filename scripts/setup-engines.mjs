#!/usr/bin/env node
/**
 * Prepares local Prisma engine artifacts so `prisma generate` works offline
 * (for sandboxes where binaries.prisma.sh is unreachable). The engines are
 * copied out of the `prisma` npm package (which bundles them as WASM) and are
 * passed to the CLI through PRISMA_SCHEMA_ENGINE_BINARY / PRISMA_QUERY_ENGINE_LIBRARY.
 *
 * Usage:  node scripts/setup-engines.mjs [--exports]
 *         eval "$(node scripts/setup-engines.mjs --exports)"
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const buildDir = path.join(path.dirname(require.resolve('prisma/package.json')), 'build');
const cacheDir = path.join(process.env.HOME ?? '/tmp', '.cache', 'bms-prisma-engines');
fs.mkdirSync(cacheDir, { recursive: true });

const schemaEngine = path.join(cacheDir, 'schema-engine');
const queryEngine = path.join(cacheDir, 'libquery_engine.so.node');

// The schema engine is *our shim script* (a node program): it speaks the RPC
// protocol and the `--datasource` CLI protocol, so the Prisma CLI can use it
// in place of the native Rust binary when that binary cannot be downloaded.
const shimSource = path.join(process.cwd(), 'scripts', 'prisma-engine-shim.mjs');
if (!fs.existsSync(schemaEngine) || fs.readFileSync(schemaEngine, 'utf8') !== fs.readFileSync(shimSource, 'utf8')) {
  fs.copyFileSync(shimSource, schemaEngine);
  fs.chmodSync(schemaEngine, 0o755);
}
if (!fs.existsSync(queryEngine)) {
  fs.copyFileSync(path.join(buildDir, 'query_engine_bg.mysql.wasm'), queryEngine);
  // The query engine only has to exist for generator download checks; the
  // client uses the WASM query compiler through the driver adapter.
}

if (process.argv.includes('--exports')) {
  console.log(`export PRISMA_SCHEMA_ENGINE_BINARY="${schemaEngine}"`);
  console.log(`export PRISMA_QUERY_ENGINE_LIBRARY="${queryEngine}"`);
} else {
  console.log(`schema engine: ${schemaEngine}`);
  console.log(`query engine:  ${queryEngine}`);
}
