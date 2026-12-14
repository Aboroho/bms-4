#!/usr/bin/env node
/**
 * Offline MySQL-compatible database server for this project.
 *
 * The production stack talks to MySQL through the `mariadb` driver adapter. This
 * script serves the *same* MySQL wire protocol from an embedded MariaDB build
 * compiled to WebAssembly (`mariadb-wasm`), so the whole app — Prisma, seeds,
 * integration tests, the built Next.js server — runs with no external database
 * and no network access.
 *
 *   node scripts/wasm-mysql/server.mjs [--port 3306] [--data .wasm-mysql/data]
 *
 * The embedded build ships without InnoDB (`-DPLUGIN_INNODB=NO`), so tables are
 * Aria/MyISAM: statements are atomic, transactions are not. Statements that
 * depend on rollback therefore fail against this server; everything else
 * behaves like MySQL. See README-mysql-wasm.md for details and how to rebuild
 * the engine with InnoDB.
 */
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openEngine } from './engine.mjs';
import { createServer } from './server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const options = {
    port: Number(process.env.PORT ?? 3306),
    host: process.env.HOST ?? '0.0.0.0',
    data: process.env.DATADIR ?? path.join(process.cwd(), '.wasm-mysql', 'data'),
    quiet: argv.includes('--quiet'),
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--port') options.port = Number(argv[++i]);
    if (argv[i] === '--data') options.data = path.resolve(argv[++i]);
  }
  return options;
}

const options = parseArgs(process.argv.slice(2));
const log = (...args) => { if (!options.quiet) console.log('[mysql-wasm]', ...args); };

fs.mkdirSync(path.dirname(options.data), { recursive: true });

const engine = await openEngine({ datadir: options.data, log });

// Tables left `crashed` by a hard stop must be repaired before serving; damaged
// ones that cannot be repaired are reported and skipped.
let crashed = [];
try {
  crashed = engine.repairCrashedTables();
} catch (error) {
  log(`startup repair failed: ${error?.message ?? error}`);
}
if (crashed.length) log(`crashed tables: ${crashed.join(', ')}`);

const server = await createServer({ engine, port: options.port, host: options.host, log });

const shutdown = async (signal) => {
  log(`${signal} received, closing`);
  try { await server.close(); } catch {}
  try { engine.close(); } catch {}
  process.exit(0);
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

log(`ready at mysql://root@${options.host}:${options.port}/ (data: ${options.data})`);
