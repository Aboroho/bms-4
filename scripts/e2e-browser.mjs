#!/usr/bin/env node
/**
 * Real-browser E2E orchestrator.
 *
 * 1. Extracts the npm-hosted Chromium (@sparticuz/chromium) and its AL2023
 *    shared libraries — no browser CDN is reachable from this environment.
 * 2. Starts a FRESH embedded PostgreSQL on port 5434 (never the documented
 *    55439 test service, never an existing/business database). The data dir
 *    lives under /tmp and is recreated on every run.
 * 3. Applies the checked-in migrations and the development seed to that
 *    disposable database only.
 * 4. Builds the production bundle against the same database and serves it
 *    on 127.0.0.1:3100.
 * 5. Production phase: runs every Playwright spec except @courier (desktop +
 *    mobile projects) against that production server.
 * 6. Courier phase: the demo courier provider is gated to development builds
 *    (never offered in a real deployment, by design). The orchestrator starts
 *    the production server with the explicit E2E-only opt-in
 *    (E2E_DEMO_COURIER=1, see src/integrations/courier/demo.ts) so the @courier
 *    specs run against the SAME production build in further Playwright
 *    invocations. There is no `next dev` phase anymore: the dev server
 *    recompiled routes mid-test (24 s+ server actions), restarted under its
 *    memory guard, and its on-demand compilation was the dominant source of
 *    "Failed to fetch" / ERR_CONNECTION_REFUSED flakes in CI.
 * 7. Tears everything down (server group, embedded PostgreSQL).
 *
 * Every Playwright phase writes into its own artifacts subdirectory, so a
 * failure in an early phase is never overwritten by a later one (the shared
 * directory used to leave only the last phase's results.json behind).
 *
 *   node scripts/e2e-browser.mjs [--skip-build] [--skip-setup]
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { brotliDecompressSync } from 'node:zlib';
import { createServer } from 'node:net';
import { randomUUID as _randomUUID } from 'node:crypto';
const crypto = { randomUUID: _randomUUID };
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(process.cwd());
const PG_PORT = Number(process.env.E2E_PG_PORT ?? 5434);
const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 3100);
const PG_DIR = process.env.E2E_PG_DIR ?? '/tmp/bms-e2e-pg';
/**
 * Isolation contract: the orchestrator only ever talks to a localhost
 * database whose name contains "e2e" and "test", never port 55439. An
 * operator-supplied E2E_DATABASE_URL must satisfy the same checks or the
 * run refuses to start (Stage 2 safety requirement).
 */
function assertDisposableUrl(url) {
  const parsed = new URL(url);
  if (!['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)) {
    throw new Error(`E2E refusing non-local database host: ${parsed.hostname}`);
  }
  if (parsed.port === '55439') {
    throw new Error('E2E refusing the documented test service on port 55439.');
  }
  const name = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!/e2e/i.test(name) || !/test/i.test(name)) {
    throw new Error(`E2E refusing database "${name}": must contain "e2e" and "test".`);
  }
}

const DATABASE_URL = process.env.E2E_DATABASE_URL
  ?? `postgresql://bms:bmspass@127.0.0.1:${PG_PORT}/bms_e2e_test?schema=public`;
assertDisposableUrl(DATABASE_URL);
const CHROMIUM_PATH = '/tmp/chromium';
const AL_LIBS = '/tmp/al2023/lib';

const args = process.argv.slice(2);
const skipBuild = args.includes('--skip-build');
const skipSetup = args.includes('--skip-setup');

function run(command, commandArgs, env = {}) {
  const result = spawnSync(command, commandArgs, {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${commandArgs.join(' ')} failed with status ${result.status}`);
  }
}

// require() is not available in ESM; use createRequire for the chromium package.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

async function ensureChromiumAsync() {
  mkdirSync(AL_LIBS, { recursive: true });
  if (!existsSync(CHROMIUM_PATH)) {
    const mod = require('@sparticuz/chromium');
    const chromium = mod.default ?? mod;
    await chromium.executablePath();
  }
  if (!existsSync(join(AL_LIBS, 'libnspr4.so'))) {
    const archive = resolve(ROOT, 'node_modules/@sparticuz/chromium/bin/al2023.tar.br');
    const input = brotliDecompressSync(await import('node:fs').then((fs) => fs.readFileSync(archive)));
    const { writeFileSync } = await import('node:fs');
    const tarPath = join(tmpdir(), 'al2023.tar');
    writeFileSync(tarPath, input);
    const tar = spawnSync('tar', ['-x', '-C', join(tmpdir(), 'al2023'), '-f', tarPath]);
    if (tar.status !== 0) throw new Error('failed to extract AL2023 libraries');
  }
}

async function portFree(port) {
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
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 1_000));
  }
  throw new Error(`server at ${url} did not become ready`);
}


/**
 * Applies prisma/migrations/<name>/migration.sql in lexicographic order with the
 * pg driver, so E2E setup does not depend on downloading a Prisma schema-engine
 * binary. The SQL files themselves are plain PostgreSQL.
 */
async function applyMigrations(databaseUrl) {
  const { Client } = require('pg');
  const { readdirSync, readFileSync } = await import('node:fs');
  const { join: joinPath } = await import('node:path');
  const dir = resolve(ROOT, 'prisma/migrations');
  const migrations = readdirSync(dir).filter((name) => !name.startsWith('.') && name !== 'migration_lock.toml').sort();
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS _prisma_migrations (
      id VARCHAR(36) PRIMARY KEY, checksum VARCHAR(64) NOT NULL, finished_at TIMESTAMPTZ,
      migration_name VARCHAR(255) NOT NULL, logs TEXT, rolled_back_at TIMESTAMPTZ,
      started_at TIMESTAMPTZ NOT NULL DEFAULT now(), applied_steps_count INTEGER NOT NULL DEFAULT 0
    )`);
    for (const name of migrations) {
      const sqlPath = joinPath(dir, name, 'migration.sql');
      if (!existsSync(sqlPath)) continue;
      const already = await client.query('SELECT 1 FROM _prisma_migrations WHERE migration_name = $1', [name]);
      if (already.rowCount > 0) continue;
      const sql = readFileSync(sqlPath, 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO _prisma_migrations (id, checksum, migration_name) VALUES ($1, $2, $3)',
          [crypto.randomUUID(), 'e2e', name],
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw new Error(`migration ${name} failed: ${error.message}`);
      }
    }
  } finally {
    await client.end();
  }
}


/**
 * The dev seed creates users with mustChangePassword=true, so the first UI
 * sign-in lands on /profile?forcePassword=1. E2E needs a deterministic
 * sign-in: keep the documented seed credentials and clear the flag here
 * (this touches only the disposable E2E database).
 */
async function resetAuthState(databaseUrl) {
  const { Client } = require('pg');
  const { hashPassword } = require('better-auth/crypto');
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    for (const [email, password] of [
      ['admin@bms.local', 'Admin@12345'],
      ['staff@bms.local', 'Staff@12345'],
    ]) {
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

let pg = null;
let next = null;

/** Stops the running web server process group (SIGTERM, then SIGKILL). */
async function stopServer() {
  if (!next) return;
  try {
    process.kill(-next.pid, 'SIGTERM');
  } catch {
    next.kill('SIGTERM');
  }
  await new Promise((r) => setTimeout(r, 2_000));
  try {
    process.kill(-next.pid, 'SIGKILL');
  } catch {
    // already gone
  }
  next = null;
}

async function shutdown() {
  await stopServer();
  if (pg) {
    try {
      await pg.stop();
    } catch {
      // already stopped
    }
    pg = null;
  }
}

process.on('SIGINT', async () => {
  await shutdown();
  process.exit(130);
});

async function main() {
  console.log('• extracting Chromium');
  await ensureChromiumAsync();

  if (!skipSetup) {
    if (!(await portFree(PG_PORT))) throw new Error(`port ${PG_PORT} is in use — refusing to share a database port`);
    console.log(`• starting disposable PostgreSQL on ${PG_PORT}`);
    rmSync(PG_DIR, { recursive: true, force: true });
    mkdirSync(PG_DIR, { recursive: true });
    const { default: EmbeddedPostgres } = require('embedded-postgres');
    pg = new EmbeddedPostgres({ databaseDir: PG_DIR, user: 'bms', password: 'bmspass', port: PG_PORT, persistent: false });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('bms_e2e_test');

    console.log('• applying migrations to the disposable database');
    await applyMigrations(DATABASE_URL);
    console.log('• seeding development data');
    run('npm', ['run', 'db:seed:dev'], { DATABASE_URL });
    console.log('• clearing forced-password flags for E2E users');
    await resetAuthState(DATABASE_URL);
  }

  const serverEnv = {
    DATABASE_URL,
    BETTER_AUTH_SECRET: 'e2e-browser-secret',
    BETTER_AUTH_URL: `http://127.0.0.1:${WEB_PORT}`,
    BETTER_AUTH_TRUSTED_ORIGINS: `http://127.0.0.1:${WEB_PORT}`,
    NODE_ENV: 'production',
    /*
     * The demo courier provider is gated to development builds so a real
     * deployment can never book against the simulator. The E2E server is not
     * a real deployment: this documented opt-in (checked by
     * isCourierDemoAllowed()) lets the @courier specs exercise booking against
     * the production build itself, instead of restarting under `next dev`.
     * Only this orchestrator sets E2E_* variables for its own server.
     */
    E2E_DEMO_COURIER: '1',
  };

  if (!skipBuild) {
    console.log('• building production bundle');
    /*
     * `next build` type-checks the whole tree in a worker whose default heap
     * (~2 GB on a 4 GB machine) is not enough for this codebase — the worker
     * aborts mid type-check with SIGABRT ("Ineffective mark-compacts near
     * heap limit"), deterministically. Raise the heap for the build tree.
     */
    run('npm', ['run', 'build'], { ...serverEnv, NODE_OPTIONS: '--max-old-space-size=3072' });
  }

  if (!(await portFree(WEB_PORT))) throw new Error(`port ${WEB_PORT} is in use`);
  console.log(`• serving on http://127.0.0.1:${WEB_PORT}`);
  next = spawn('npx', ['next', 'start', '-p', String(WEB_PORT), '-H', '127.0.0.1'], {
    cwd: ROOT,
    env: { ...process.env, ...serverEnv },
    stdio: ['ignore', 'inherit', 'inherit'],
    // Own process group so teardown can reap the whole npx → next → server tree.
    detached: true,
  });
  await waitForHttp(`http://127.0.0.1:${WEB_PORT}/login`);

  const artifactsRoot = process.env.E2E_ARTIFACTS_DIR || '/tmp/bms-e2e-artifacts';
  const testEnv = {
    ...process.env,
    ...serverEnv,
    E2E_BASE: `http://127.0.0.1:${WEB_PORT}`,
    E2E_DATABASE_URL: DATABASE_URL,
    E2E_CHROMIUM: CHROMIUM_PATH,
    E2E_AL_LIBS: AL_LIBS,
    /*
     * Playwright streams traces/screencasts/failure artifacts to disk while
     * tests run. The artifacts therefore live OUTSIDE the watched project
     * tree. Each phase gets its own subdirectory: with one shared directory,
     * every phase wiped the previous phase's results.json and HTML report, so
     * a phase-1 failure was undiagnosable after the courier phase ran.
     */
    E2E_ARTIFACTS_DIR: join(artifactsRoot, 'phase-1-production'),
  };

  /*
   * One worker, like the courier phase. Two Chromium workers plus the embedded
   * database and the Next server oversubscribe this machine: pages then miss the
   * UI waits (the order picker, a dev reload) and the run reports timeouts that
   * are scheduler noise, not product defects. A deterministic suite is worth the
   * extra wall-clock time.
   */
  // `E2E_GREP` narrows the production phase to matching titles for a fast
  // targeted rerun; the courier phase is skipped because a filter usually
  // names one production spec.
  const grep = process.env.E2E_GREP;
  const projectFilter = process.env.E2E_PROJECT ? ['--project', process.env.E2E_PROJECT] : [];
  console.log(`• running Playwright — production phase (desktop + mobile, @courier skipped)${grep ? ` [grep: ${grep}]` : ''}`);
  // `--retries=1` mirrors the courier phase: on this memory-constrained
  // sandbox a heavy test (mobile double-submit) can stall mid-navigation
  // under full-suite load (page.url() polls "" while the renderer/page is
  // starved) even though it passes isolated and the app behaved correctly.
  // One retry absorbs that scheduling noise without masking real failures,
  // which fail deterministically on both attempts.
  const phase1Args = ['playwright', 'test', '--grep-invert', '@courier', '--workers=1', '--retries=1', ...projectFilter];
  if (grep) phase1Args.push('--grep', grep);
  const phase1 = spawnSync('npx', phase1Args, {
    cwd: ROOT,
    stdio: 'inherit',
    env: testEnv,
  });
  const phase1Status = phase1.status ?? 1;
  if (grep) {
    process.exitCode = phase1Status;
    return;
  }

  /*
   * Phase 2 — demo courier, against the SAME production server. The server
   * runs with E2E_DEMO_COURIER=1 (see serverEnv above), which is the only
   * reason isCourierDemoAllowed() offers the demo provider outside dev.
   * Restarting under `next dev` used to be the alternative, but the dev
   * server was the dominant CI flake source: it compiled routes lazily
   * mid-test (24 s server actions while Chromium and the database were also
   * resident), restarted under Next's memory guard, and those races surfaced
   * as ERR_CONNECTION_REFUSED / "Failed to fetch" / lost navigations. The
   * production build serves the identical app behaviour with none of that.
   *
   * One Playwright invocation per project, each with its own artifacts
   * directory. Both projects share the one production server: unlike
   * `next dev`, it accumulates nothing between runs.
   */
  let phase2Status = 0;
  for (const project of ['desktop', 'mobile']) {
    console.log(`• running Playwright — courier phase (${project}, production server)`);
    const run = spawnSync(
      'npx',
      ['playwright', 'test', '--grep', '@courier', '--project', project, '--workers=1', '--retries=1'],
      {
        cwd: ROOT,
        stdio: 'inherit',
        env: {
          ...testEnv,
          E2E_ARTIFACTS_DIR: join(artifactsRoot, `phase-2-courier-${project}`),
        },
      },
    );
    phase2Status |= run.status ?? 1;
  }
  process.exitCode = phase1Status | phase2Status;
}

try {
  await main();
} finally {
  await shutdown();
}
