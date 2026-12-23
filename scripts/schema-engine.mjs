#!/usr/bin/env node
/**
 * WASM-backed `schema-engine` binary replacement for the Prisma 7.x CLI.
 *
 * Prisma 7.x runs migrate/introspection commands by spawning a native
 * `schema-engine` binary that it downloads from binaries.prisma.sh. When that
 * host is unreachable (offline CI, restricted networks) the download fails and
 * every `prisma migrate ...`, `prisma db ...` and even `prisma generate`
 * (engine version resolution) aborts.
 *
 * Prisma officially supports overriding the binary with the
 * `PRISMA_SCHEMA_ENGINE_BINARY` environment variable. This script is such a
 * replacement: it speaks the exact wire protocol the Prisma 7.x CLI uses
 * (JSON-RPC messages separated by a trailing space on stdin, line-delimited
 * JSON responses on stdout) and implements it on top of the WASM schema engine
 * (`@prisma/schema-engine-wasm`, the same engine Prisma 7.10.1 ships) driven
 * through the `@prisma/adapter-pg` driver adapter — the same stack the app
 * runtime uses, including the catalog-type pool shim from
 * scripts/prisma-pg-catalog.ts so that `migrate dev` database introspection
 * does not fail on PostgreSQL catalog types (`name`, `regclass`, ...).
 *
 * Wire contract (from prisma@7.10.1 `node_modules/prisma/build/cli.js`):
 *  - spawn args: `--datamodels <file>` (repeated), `--datasource <json>`,
 *    `--enabled-preview-features <csv>`, `--extension-types <json>`
 *    CLI subcommands: `--datasource <json> cli <can-connect-to-database|create-database>`
 *  - stdin: `JSON.stringify({ id, jsonrpc: '2.0', method, params })` + ' '
 *  - stdout: one JSON object per line:
 *      { id, jsonrpc: '2.0', result }  |  { id, jsonrpc: '2.0', error }
 *    with error = { message, data: { is_panic, message, error_code?, error } }
 *  - stderr: tracing-style JSON log lines { level, target, fields: { message } }
 *    (first line is a banner; `cli` subcommand parsing skips it)
 *
 * Usage (normally wired up automatically by the npm scripts):
 *   PRISMA_SCHEMA_ENGINE_BINARY=$PWD/scripts/schema-engine.mjs npx prisma migrate deploy
 */

import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// optional raw debug log (SCHEMA_ENGINE_DEBUG=/path/to/file)
// ---------------------------------------------------------------------------

const DEBUG_FILE = process.env.SCHEMA_ENGINE_DEBUG ?? null;
const dlog = (message) => {
  if (DEBUG_FILE) {
    require('fs').appendFileSync(DEBUG_FILE, `${new Date().toISOString()} ${message}\n`);
  }
};

// The WASM engine's panic hook writes through this global (see
// @prisma/internals WasmPanicRegistry). Without it, any engine panic surfaces
// as "Cannot read properties of undefined (reading 'set_message')".
class WasmPanicRegistry {
  message = '';
  get() {
    return `${this.message}`;
  }
  // Called by the Wasm panic hook only.
  set_message(value) {
    this.message = `RuntimeError: ${value}`;
    dlog(`wasm panic: ${this.message}`);
  }
}
globalThis.PRISMA_WASM_PANIC_REGISTRY = new WasmPanicRegistry();

process.on('uncaughtException', (err) => {
  dlog(`uncaughtException: ${err?.stack ?? err}`);
  const panic = globalThis.PRISMA_WASM_PANIC_REGISTRY?.get?.();
  logError(panic ? `${panic}: ${err?.message ?? err}` : `uncaughtException: ${err?.message ?? err}`);
  process.exit(1);
});
process.on('unhandledRejection', (err) => {
  dlog(`unhandledRejection: ${err?.stack ?? err}`);
  const panic = globalThis.PRISMA_WASM_PANIC_REGISTRY?.get?.();
  logError(panic ? `${panic}: ${err?.message ?? err}` : `unhandledRejection: ${err?.message ?? err}`);
  process.exit(1);
});

// ---------------------------------------------------------------------------
// small logging helpers (tracing-style JSON on stderr, like the native engine)
// ---------------------------------------------------------------------------

function trace(level, fields) {
  process.stderr.write(JSON.stringify({ level, target: 'schema_engine::logger', fields }) + '\n');
}

const logInfo = (message) => trace('INFO', { message });
const logError = (message, errorCode) =>
  trace('ERROR', errorCode ? { message, error_code: errorCode } : { message });

// ---------------------------------------------------------------------------
// pg pool with catalog-type protection (shared with the app runtime)
// ---------------------------------------------------------------------------

function loadCatalogShim() {
  // The shim is TypeScript; register tsx's CJS loader, then require it. This
  // keeps a single source of truth for the catalog-type whitelist.
  require('tsx/cjs');
  return require('./prisma-pg-catalog.ts');
}

function makeAdapterFactory(catalogShim, PrismaPg, url, shadowUrl) {
  const wrap = (adapterPromise) => adapterPromise.then((a) => catalogShim.wrapAdapterQueryRaw(a));
  const base = new PrismaPg(catalogShim.createCatalogSafePool(url));
  const factory = {
    adapterName: base.adapterName,
    provider: base.provider,
    connect: () => wrap(base.connect()),
  };

  if (shadowUrl) {
    factory.connectToShadowDb = async () => {
      await ensureDatabaseExists(shadowUrl);
      const shadow = new PrismaPg(catalogShim.createCatalogSafePool(shadowUrl));
      return wrap(shadow.connect());
    };
    return factory;
  }

  // PrismaPg's own connectToShadowDb() creates a random database but then
  // reconnects with `{ ...this.config, database }` — when the pool was built
  // from a connectionString, node-pg lets the URL's database win and the
  // "shadow" connection silently lands on the main database (migrations then
  // fail with "already exists"). Create the shadow database ourselves and
  // connect with a fully substituted URL instead.
  factory.connectToShadowDb = async () => {
    const database = `prisma_migrate_shadow_db_${globalThis.crypto.randomUUID()}`;
    const shadowUrl2 = urlWithDatabase(url, database);
    await ensureDatabaseExists(shadowUrl2);
    const shadowPool = catalogShim.createCatalogSafePool(shadowUrl2);
    const shadow = new PrismaPg(shadowPool);
    const adapter = await wrap(shadow.connect());
    const origDispose = adapter.dispose.bind(adapter);
    adapter.dispose = async () => {
      await origDispose();
      await shadowPool.end().catch(() => {});
      await dropDatabase(url, database);
    };
    return adapter;
  };
  return factory;
}

function urlWithDatabase(url, database) {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}

async function dropDatabase(url, database) {
  const admin = pgClient(maintenanceUrl(url));
  const quoted = `"${database.replace(/"/g, '""')}"`;
  try {
    await admin.connect();
    try {
      await admin.query(`DROP DATABASE IF EXISTS ${quoted} WITH (FORCE)`);
    } catch {
      await admin.query(`DROP DATABASE IF EXISTS ${quoted}`);
    }
  } catch {
    /* best effort */
  } finally {
    try {
      await admin.end();
    } catch {
      /* ignore */
    }
  }
}

// ---------------------------------------------------------------------------
// raw database helpers (cli subcommands + createDatabase RPC)
// ---------------------------------------------------------------------------

function pgClient(url) {
  const pg = require('pg');
  return new pg.Client({ connectionString: url });
}

function classifyPgError(err, url) {
  let host = 'localhost';
  let dbName;
  try {
    const u = new URL(url);
    host = `${u.hostname}:${u.port || '5432'}`;
    dbName = decodeURIComponent(u.pathname.replace(/^\//, '').split('/')[0]);
  } catch {
    /* keep defaults */
  }
  if (err && err.code === '3D000') {
    return {
      code: 'P1003',
      message: `Database \`${dbName}\` does not exist on the database server at \`${host}\`.`,
    };
  }
  return {
    code: 'P1001',
    message: `Can't reach database server at \`${host}\`: ${err?.message ?? String(err)}`,
  };
}

async function tryConnect(url) {
  const client = pgClient(url);
  try {
    await client.connect();
    await client.query('SELECT 1');
    return { ok: true };
  } catch (err) {
    return { ok: false, err };
  } finally {
    try {
      await client.end();
    } catch {
      /* ignore */
    }
  }
}

function maintenanceUrl(url) {
  const u = new URL(url);
  u.pathname = '/postgres';
  return u.toString();
}

async function ensureDatabaseExists(url) {
  const probe = await tryConnect(url);
  if (probe.ok) return;
  if (probe.err && probe.err.code === '42P04') return; // already exists (race)
  if (!probe.err || probe.err.code !== '3D000') throw probe.err;
  const u = new URL(url);
  const dbName = decodeURIComponent(u.pathname.replace(/^\//, '').split('/')[0]);
  const admin = pgClient(maintenanceUrl(url));
  try {
    await admin.connect();
    await admin.query(`CREATE DATABASE "${dbName.replace(/"/g, '""')}"`);
  } catch (err) {
    if (!(err && err.code === '42P04')) throw err; // already exists is fine
  } finally {
    try {
      await admin.end();
    } catch {
      /* ignore */
    }
  }
}

// ---------------------------------------------------------------------------
// cli subcommand mode: `schema-engine --datasource <json> cli <command>`
// Prisma parses stderr by dropping the first line and JSON-parsing the rest
// (`m2e`), looking for { level: 'ERROR', target: 'schema_engine::logger' }.
// ---------------------------------------------------------------------------

async function runCli(command, datasource) {
  // banner (first stderr line is always skipped by the CLI's parser)
  process.stderr.write(`schema-engine-wasm cli ${command} (d1b3f377)\n`);

  const url = datasource?.url;
  if (!url) {
    logError('Connection url is empty. See https://pris.ly/d/config-url', 'P1012');
    process.exit(1);
  }

  if (command === 'can-connect-to-database') {
    const probe = await tryConnect(url);
    if (probe.ok) {
      process.exit(0);
    }
    const { code, message } = classifyPgError(probe.err, url);
    logError(message, code);
    process.exit(1);
  }

  if (command === 'create-database') {
    try {
      await ensureDatabaseExists(url);
      process.exit(0);
    } catch (err) {
      const { code, message } = classifyPgError(err, url);
      logError(message, code);
      process.exit(1);
    }
  }

  logError(`Unknown command: ${command}`, 'P1012');
  process.exit(1);
}

// ---------------------------------------------------------------------------
// RPC mode
// ---------------------------------------------------------------------------

function serializeError(err) {
  const message = err?.message ? String(err.message) : String(err);
  const stack = err?.stack ? String(err.stack) : '';
  const isPanic =
    (err && err.name === 'RuntimeError') ||
    /\bunreachable\b|memory access out of bounds|call panic/i.test(message);
  const errorCode = typeof err?.code === 'string' && /^P\d{4}$/.test(err.code) ? err.code : undefined;
  return {
    code: -32000,
    message,
    data: {
      is_panic: isPanic,
      message,
      ...(errorCode ? { error_code: errorCode } : {}),
      error: { message, backtrace: stack },
    },
  };
}

/** Extract one JSON value from the head of `buf`; returns [value, rest] or null. */
function takeJsonValue(buf) {
  let i = 0;
  while (i < buf.length && /\s/.test(buf[i])) i++;
  if (i >= buf.length) return ['', null];
  const start = i;
  const open = buf[i];
  if (open !== '{' && open !== '[') {
    // not a JSON object/array — skip the token (defensive)
    const m = buf.slice(i).match(/^\S+/);
    return [buf.slice(0, i + (m ? m[0].length : 0)), null];
  }
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let j = i; j < buf.length; j++) {
    const ch = buf[j];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 0) return [buf.slice(start, j + 1), buf.slice(j + 1)];
    }
  }
  return ['', buf]; // incomplete — wait for more data
}

async function runRpc(opts) {
  const url = opts.datasource?.url;
  if (!url) throw new Error('Connection url is empty. See https://pris.ly/d/config-url');
  const shadowUrl = opts.datasource?.shadowDatabaseUrl;

  const catalogShim = loadCatalogShim();
  const { PrismaPg } = await import('@prisma/adapter-pg');
  const { bindMigrationAwareSqlAdapterFactory } = await import('@prisma/driver-adapter-utils');
  const { SchemaEngine } = await import('@prisma/schema-engine-wasm');

  const datamodels = opts.datamodels.map((file) => [file, readFileSync(file, 'utf8')]);

  const factory = bindMigrationAwareSqlAdapterFactory(
    makeAdapterFactory(catalogShim, PrismaPg, url, shadowUrl),
  );

  const engine = await SchemaEngine.new(
    // The engine requires `undefined` or a non-empty list.
    { datamodels: datamodels.length > 0 ? datamodels : undefined },
    (message) => logInfo(String(message)),
    factory,
  );

  const currentUrl = url;

  // The CLI prints `migrate diff` output through an engine-initiated `print`
  // request: the engine sends { method: 'print', id, params: { content } } and
  // the CLI writes `content` to stdout, then ACKs { id, result: {} } back on
  // stdin. Emulate that handshake for results that carry their output in a
  // `stdout` field (DiffResult).
  let printSeq = 0;
  const pendingPrints = new Map();
  function sendPrint(content) {
    return new Promise((resolve) => {
      const id = `print-${++printSeq}`;
      pendingPrints.set(id, resolve);
      process.stdout.write(
        JSON.stringify({ method: 'print', id, jsonrpc: '2.0', params: { content } }) + '\n',
      );
    });
  }

  async function handle(msg) {
    const { id, method, params } = msg ?? {};
    if (!method) {
      // Print ACK from the CLI: { id: 'print-N', jsonrpc, result: {} }.
      const resolve = pendingPrints.get(id);
      if (resolve) {
        pendingPrints.delete(id);
        resolve();
      }
      return;
    }
    dlog(`--> ${method} ${JSON.stringify(params)?.slice(0, 4000)}`);
    try {
      let result;
      switch (method) {
        case 'applyMigrations':
        case 'createMigration':
        case 'dbExecute':
        case 'devDiagnostic':
        case 'diagnoseMigrationHistory':
        case 'ensureConnectionValidity':
        case 'introspect':
        case 'introspectSql':
        case 'diff':
        case 'markMigrationApplied':
        case 'markMigrationRolledBack':
        case 'reset':
        case 'schemaPush':
          result = await engine[method](params);
          break;
        case 'evaluateDataLoss':
          try {
            result = await engine.evaluateDataLoss(params);
          } catch (err) {
            // On a database where the history was just applied (fresh `migrate
            // dev`), devDiagnostic cached the shadow schema under the
            // applied-subset key while evaluateDataLoss looks up the full
            // migration list, and the wasm connector refuses to build a shadow
            // schema without an external factory. Warm the cache with a shadow
            // diagnose pass (which does have the adapter factory) and retry.
            if (!String(err?.message ?? err).includes('external factory')) throw err;
            dlog('evaluateDataLoss cache miss — warming via diagnoseMigrationHistory');
            await engine.diagnoseMigrationHistory({
              migrationsList: params.migrationsList,
              optInToShadowDatabase: true,
              filters: params.filters,
            });
            result = await engine.evaluateDataLoss(params);
          }
          break;
        case 'getDatabaseVersion':
          result = await engine.version(params ?? null);
          break;
        case 'debugPanic':
          engine.debugPanic();
          result = null;
          break;
        case 'createDatabase':
          await ensureDatabaseExists(params?.url ?? currentUrl);
          result = { databaseName: undefined };
          break;
        case 'getDatabaseDescription':
          throw Object.assign(
            new Error('getDatabaseDescription is not supported by the WASM schema engine.'),
            { code: 'P1012' },
          );
        default:
          throw Object.assign(new Error(`Unknown schema engine method: ${method}`), { code: 'P1012' });
      }
      dlog(`<-- ${method} ok ${JSON.stringify(result)?.slice(0, 600)}`);
      if (result && typeof result.stdout === 'string' && result.stdout.length > 0) {
        await sendPrint(result.stdout);
      }
      if (id !== undefined) {
        process.stdout.write(
          JSON.stringify({ id, jsonrpc: '2.0', result: result === undefined ? null : result }) + '\n',
        );
      }
    } catch (err) {
      dlog(`<-- ${method} error: ${err?.stack ?? err}`);
      const payload = serializeError(err);
      logError(payload.message, payload.data.error_code);
      if (id !== undefined) {
        process.stdout.write(JSON.stringify({ id, jsonrpc: '2.0', error: payload }) + '\n');
      }
    }
  }

  let buffer = '';
  let queue = Promise.resolve();

  function pump() {
    for (;;) {
      const [raw, rest] = takeJsonValue(buffer);
      if (rest === null) {
        // consumed a non-JSON token or empty
        if (raw === '') return;
        buffer = rest === null ? buffer.slice(raw.length) : buffer;
        continue;
      }
      if (rest === buffer) return; // incomplete value — wait for more data
      buffer = rest;
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        continue;
      }
      // Print ACKs must resolve immediately: the request handler that is
      // awaiting the ACK sits at the head of the sequential queue.
      if (msg && !msg.method && pendingPrints.has(msg.id)) {
        const resolve = pendingPrints.get(msg.id);
        pendingPrints.delete(msg.id);
        resolve();
        continue;
      }
      queue = queue.then(() => handle(msg));
    }
  }

  process.stdin.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    pump();
  });
  process.stdin.on('end', () => {
    queue
      .catch(() => {})
      .then(() => {
        try {
          engine.free();
        } catch {
          /* ignore */
        }
        process.exit(0);
      });
  });
  process.stdin.on('error', () => {});
}

// ---------------------------------------------------------------------------
// argv parsing + entrypoint
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = {
    datamodels: [],
    datasource: null,
    enabledPreviewFeatures: null,
    extensionTypes: null,
    cliCommand: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--datamodels') opts.datamodels.push(argv[++i]);
    else if (a === '--datasource') opts.datasource = JSON.parse(argv[++i]);
    else if (a === '--enabled-preview-features')
      opts.enabledPreviewFeatures = argv[++i].split(',').filter(Boolean);
    else if (a === '--extension-types') opts.extensionTypes = JSON.parse(argv[++i]);
    else if (a === 'cli') {
      opts.cliCommand = argv[++i];
      break;
    }
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
dlog(`started argv=${JSON.stringify(process.argv.slice(2))}`);

if (opts.cliCommand) {
  runCli(opts.cliCommand, opts.datasource).catch((err) => {
    const { code, message } = classifyPgError(err, opts.datasource?.url ?? '');
    logError(message, code);
    process.exit(1);
  });
} else {
  runRpc(opts).catch((err) => {
    logError(err?.message ? String(err.message) : String(err));
    process.exit(1);
  });
}
