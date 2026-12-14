#!/usr/bin/env node
/**
 * DESTRUCTIVE database reset.
 *
 * Drops every table in the target database, applies the baseline migration and
 * runs either the production seed or the development seed.
 *
 * Guard rails:
 *   - refuses to run when NODE_ENV=production unless ALLOW_PRODUCTION_RESET=1,
 *   - refuses when the database name looks like production (no "test"/"dev"
 *     marker) unless --force is passed together with ALLOW_PRODUCTION_RESET=1,
 *   - prints the target database and asks nothing: it is meant for scripts.
 *
 * Usage:
 *   node scripts/db-reset.mjs                 # production seed (baseline data only)
 *   node scripts/db-reset.mjs --dev           # development seed (sample catalogue)
 *   ALLOW_PRODUCTION_RESET=1 node scripts/db-reset.mjs --force
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mariadb from 'mariadb';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const args = new Set(process.argv.slice(2));
const isDev = args.has('--dev');
const force = args.has('--force');
// Load .env when the caller did not export DATABASE_URL (server scripts do not
// read .env automatically the way Next.js does).
const envFile = path.join(root, process.env.ENV_FILE || '.env');
if (!process.env.DATABASE_URL && fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    if (process.env[match[1]] !== undefined) continue;
    process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
}
const url = process.env.DATABASE_URL;

if (!url) {
  console.error('DATABASE_URL is required.');
  process.exit(1);
}
const parsed = new URL(url);
const database = parsed.pathname.replace(/^\//, '');
const productionReset = process.env.ALLOW_PRODUCTION_RESET === '1';

if (process.env.NODE_ENV === 'production' && !productionReset) {
  console.error('Refusing to reset: NODE_ENV=production. Set ALLOW_PRODUCTION_RESET=1 to confirm.');
  process.exit(1);
}
const looksDisposable = /(test|dev|local|staging)/i.test(database);
if (!looksDisposable && !(productionReset && force)) {
  console.error(
    `Refusing to reset database "${database}": the name does not look like a development database.\n` +
      'Set ALLOW_PRODUCTION_RESET=1 and pass --force to confirm.',
  );
  process.exit(1);
}

console.log(`Resetting ${parsed.hostname}:${parsed.port || 3306}/${database} (${isDev ? 'development' : 'production'} seed)`);

const conn = await mariadb.createConnection({
  host: parsed.hostname,
  port: parsed.port ? Number(parsed.port) : 3306,
  user: decodeURIComponent(parsed.username),
  password: decodeURIComponent(parsed.password),
  database,
  multipleStatements: false,
});
const tables = await conn.query('SHOW TABLES');
await conn.query('SET FOREIGN_KEY_CHECKS = 0');
for (const row of tables) {
  for (const name of Object.values(row)) {
    await conn.query(`DROP TABLE IF EXISTS \`${name}\``);
  }
}
await conn.query('SET FOREIGN_KEY_CHECKS = 1');
await conn.end();

// --env-file makes .env available to the child processes too.
const childEnv = { ...process.env };
const runTs = (script, extraEnv = {}) =>
  execFileSync(process.execPath, [path.join(root, 'scripts', 'run-ts.mjs'), script], {
    stdio: 'inherit',
    env: { ...childEnv, ...extraEnv },
  });
execFileSync(process.execPath, ['--env-file', envFile, path.join(root, 'scripts', 'migrate.mjs')], { stdio: 'inherit', env: childEnv });
runTs('prisma/seed.ts');
if (isDev) runTs('prisma/seed-dev.ts');
console.log('Database reset complete.');
