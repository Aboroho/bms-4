#!/usr/bin/env node
/**
 * Browser performance orchestrator.
 *
 * 1. Extracts the npm-hosted Chromium and its AL2023 libraries.
 * 2. Starts a FRESH disposable PostgreSQL under /tmp (never port 55439, never
 *    an existing database) whose name contains "perf" and "test".
 * 3. Applies migrations, runs the development seed (users, stores, catalogue),
 *    then appends synthetic volume (`seed-volume.mjs`).
 * 4. Builds the production bundle and serves it on 127.0.0.1:3101. With
 *    `--profiler` it builds against React's profiling entry so `<Profiler>`
 *    callbacks fire, and writes `browser-<project>-profiler.json`.
 * 5. Runs Playwright (desktop + mobile) writing JSON artifacts to
 *    perf-artifacts/, then tears everything down.
 *
 *   node scripts/perf/browser.mjs [--skip-build] [--profiler] [--project=desktop]
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { brotliDecompressSync } from 'node:zlib';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const ROOT = resolve(process.cwd());
const PG_PORT = Number(process.env.PERF_BROWSER_PG_PORT ?? 5436);
const WEB_PORT = Number(process.env.PERF_BROWSER_WEB_PORT ?? 3101);
const PG_DIR = process.env.PERF_BROWSER_PG_DIR ?? '/tmp/bms-perf-browser-pg';
const DATABASE_URL = process.env.PERF_DATABASE_URL ?? `postgresql://bms:bmspass@127.0.0.1:${PG_PORT}/bms_perf_browser_test?schema=public`;
const CHROMIUM_PATH = process.env.E2E_CHROMIUM ?? '/tmp/chromium';
const AL_LIBS = process.env.E2E_AL_LIBS ?? '/tmp/al2023/lib';

function assertDisposableUrl(url) {
  const parsed = new URL(url);
  if (!['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)) throw new Error(`refusing non-local database host: ${parsed.hostname}`);
  if (parsed.port === '55439') throw new Error('refusing the documented application database on port 55439');
  const name = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!/perf/i.test(name) || !/test/i.test(name)) throw new Error(`refusing database "${name}": must contain "perf" and "test"`);
  if (/prod|live|staging/i.test(name)) throw new Error(`refusing production-like database "${name}"`);
}
assertDisposableUrl(DATABASE_URL);

const skipBuild = process.argv.includes('--skip-build');
const profiler = process.argv.includes('--profiler');
const serveOnly = process.argv.includes('--serve');
const projectArg = process.argv.find((arg) => arg.startsWith('--project='));
const project = projectArg ? projectArg.split('=')[1] : null;
const artifactSuffix = profiler ? '-profiler' : '';
const serverEnv = {
  DATABASE_URL,
  BETTER_AUTH_SECRET: 'perf-browser-secret',
  BETTER_AUTH_URL: `http://127.0.0.1:${WEB_PORT}`,
  BETTER_AUTH_TRUSTED_ORIGINS: `http://127.0.0.1:${WEB_PORT}`,
  NODE_ENV: 'production',
  ...(profiler ? { NEXT_PUBLIC_PERF_PROFILER: '1' } : {}),
  DATABASE_QUERY_PROFILING: 'true',
  DATABASE_SLOW_QUERY_MS: '250',
};

function run(command, args, env = {}) {
  const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ...env } });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed with status ${result.status}`);
}

async function ensureChromium() {
  mkdirSync(AL_LIBS, { recursive: true });
  if (!existsSync(CHROMIUM_PATH)) {
    const mod = require('@sparticuz/chromium');
    const chromium = mod.default ?? mod;
    await chromium.executablePath();
  }
  if (!existsSync(join(AL_LIBS, 'libnspr4.so'))) {
    const { readFileSync, writeFileSync } = await import('node:fs');
    const archive = resolve(ROOT, 'node_modules/@sparticuz/chromium/bin/al2023.tar.br');
    const input = brotliDecompressSync(readFileSync(archive));
    const tarPath = join(tmpdir(), 'al2023.tar');
    writeFileSync(tarPath, input);
    mkdirSync(join(tmpdir(), 'al2023'), { recursive: true });
    const tar = spawnSync('tar', ['-x', '-C', join(tmpdir(), 'al2023'), '-f', tarPath]);
    if (tar.status !== 0) throw new Error('failed to extract AL2023 libraries');
  }
}

function portFree(port) {
  return new Promise((resolvePort) => {
    const probe = createServer();
    probe.once('error', () => resolvePort(false));
    probe.once('listening', () => probe.close(() => resolvePort(true)));
    probe.listen(port, '127.0.0.1');
  });
}

async function waitForHttp(url, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { redirect: 'manual' });
      if (res.status < 500) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1_000));
  }
  throw new Error(`server at ${url} did not become ready`);
}

async function migrate(url) {
  const { Client } = require('pg');
  const { readdirSync, readFileSync } = await import('node:fs');
  const dir = resolve(ROOT, 'prisma/migrations');
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const names = readdirSync(dir).filter((name) => !name.startsWith('.') && name !== 'migration_lock.toml').sort();
    for (const name of names) {
      const file = join(dir, name, 'migration.sql');
      if (!existsSync(file)) continue;
      await client.query(readFileSync(file, 'utf8'));
    }
  } finally {
    await client.end();
  }
}

async function resetAuthState(url) {
  const { Client } = require('pg');
  const { hashPassword } = require('better-auth/crypto');
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    for (const [email, password] of [['admin@bms.local', 'Admin@12345'], ['staff@bms.local', 'Staff@12345']]) {
      const hashed = await hashPassword(password);
      await client.query('UPDATE "User" SET "mustChangePassword" = false WHERE email = $1', [email]);
      await client.query(
        `UPDATE "Account" SET password = $1 WHERE "userId" = (SELECT id FROM "User" WHERE email = $2) AND "providerId" = 'credential'`,
        [hashed, email],
      );
    }
  } finally {
    await client.end();
  }
}

let pgServer = null;
let server = null;

async function shutdown() {
  if (server) {
    try {
      process.kill(-server.pid, 'SIGTERM');
    } catch {
      server.kill('SIGTERM');
    }
    await new Promise((r) => setTimeout(r, 2_000));
    try {
      process.kill(-server.pid, 'SIGKILL');
    } catch {
      /* gone */
    }
    server = null;
  }
  if (pgServer) {
    try {
      await pgServer.stop();
    } catch {
      /* gone */
    }
    pgServer = null;
  }
}

process.on('SIGINT', async () => {
  await shutdown();
  process.exit(130);
});

async function main() {
  console.log('• extracting Chromium');
  await ensureChromium();

  if (!(await portFree(PG_PORT))) throw new Error(`port ${PG_PORT} is in use`);
  if (!(await portFree(WEB_PORT))) throw new Error(`port ${WEB_PORT} is in use`);

  console.log(`• starting disposable PostgreSQL on ${PG_PORT}`);
  rmSync(PG_DIR, { recursive: true, force: true });
  mkdirSync(PG_DIR, { recursive: true });
  const { default: EmbeddedPostgres } = require('embedded-postgres');
  pgServer = new EmbeddedPostgres({ databaseDir: PG_DIR, user: 'bms', password: 'bmspass', port: PG_PORT, persistent: false });
  await pgServer.initialise();
  await pgServer.start();
  await pgServer.createDatabase('bms_perf_browser_test');

  console.log('• applying migrations');
  await migrate(DATABASE_URL);
  console.log('• seeding development data');
  run('npm', ['run', 'db:seed:dev'], { DATABASE_URL });
  console.log('• adding performance volume');
  run('node', ['scripts/perf/seed-volume.mjs'], { PERF_DATABASE_URL: DATABASE_URL });
  await resetAuthState(DATABASE_URL);

  if (!skipBuild) {
    console.log(`• building production bundle${profiler ? ' (React profiling build)' : ''}`);
    run('npm', ['run', 'build'], serverEnv);
  }

  console.log(`• serving on http://127.0.0.1:${WEB_PORT}`);
  server = spawn('npx', ['next', 'start', '-p', String(WEB_PORT), '-H', '127.0.0.1'], {
    cwd: ROOT,
    env: { ...process.env, ...serverEnv },
    stdio: ['ignore', 'inherit', 'inherit'],
    detached: true,
  });
  await waitForHttp(`http://127.0.0.1:${WEB_PORT}/login`);

  if (serveOnly) {
    console.log(`• serving for manual measurements (load test / SQL comparison) on http://127.0.0.1:${WEB_PORT}`);
    console.log(`  PERF_DATABASE_URL=${DATABASE_URL}`);
    await new Promise(() => {});
  }

  mkdirSync(resolve(ROOT, 'perf-artifacts'), { recursive: true });
  const playwrightArgs = ['playwright', 'test', '--config', 'playwright.perf.config.ts'];
  if (project) playwrightArgs.push(`--project=${project}`);
  const result = spawnSync('npx', playwrightArgs, {
    cwd: ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      ...serverEnv,
      E2E_BASE: `http://127.0.0.1:${WEB_PORT}`,
      E2E_DATABASE_URL: DATABASE_URL,
      E2E_CHROMIUM: CHROMIUM_PATH,
      E2E_AL_LIBS: AL_LIBS,
      PERF_ARTIFACT_SUFFIX: artifactSuffix,
    },
  });
  process.exitCode = result.status ?? 1;
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await shutdown();
  });
