#!/usr/bin/env node
/**
 * Runs a TypeScript application script (seed, integrity check) with:
 *   - .env loaded,
 *   - `server-only` resolved to its published empty build (the marker is a
 *     Next.js guard, not a runtime dependency),
 *   - tsx for TypeScript + the tsconfig `@/` path alias.
 *
 * Usage: node scripts/run-ts.mjs prisma/seed.ts [extra args...]
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const target = process.argv[2];
if (!target) {
  console.error('Usage: node scripts/run-ts.mjs <script.ts>');
  process.exit(1);
}

const envFile = path.join(root, process.env.ENV_FILE || '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!match || process.env[match[1]] !== undefined) continue;
    process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
}

// Node option flags must come first; `--import` of the preload hooks the
// CommonJS resolver, then tsx registers the TypeScript loader.
const preload = path.join(here, 'server-only-preload.mjs');
const result = spawnSync(
  process.execPath,
  ['--import', preload, '--import', 'tsx', path.join(root, target), ...process.argv.slice(3)],
  { stdio: 'inherit', env: process.env, cwd: root },
);
process.exit(result.status ?? 1);
