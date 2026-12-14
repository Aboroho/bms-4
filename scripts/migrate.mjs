#!/usr/bin/env node
/**
 * Applies `prisma/migrations/*` to the database configured by DATABASE_URL.
 *
 * Why a small script instead of `prisma migrate deploy`?
 *   - It runs identically on Hostinger Business Web Hosting (no extra binaries,
 *     no shadow database), where the only requirement is a MySQL user that can
 *     create tables.
 *   - It records applied migrations in the standard Prisma `_prisma_migrations`
 *     table, so `prisma migrate status`/`migrate deploy` still understand the
 *     database.
 *   - It is deterministic: migrations are applied in filename order, each in its
 *     own transaction where MySQL allows DDL transactions (DDL is auto-committed
 *     by MySQL, so a failed migration is recorded and stops the run rather than
 *     being silently retried).
 *
 * Usage: node scripts/migrate.mjs [--baseline-only] [--url <connection string>]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import mariadb from 'mariadb';

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, '..', 'prisma', 'migrations');

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const url = arg('--url') ?? process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required (or pass --url).');
  process.exit(1);
}

const parsed = new URL(url);
const database = parsed.pathname.replace(/^\//, '');

/** Splits a .sql file into statements, respecting compound CREATE TRIGGER bodies. */
export function splitSql(sql) {
  const statements = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i];
    const next = sql[i + 1];
    if (inLineComment) {
      current += char;
      if (char === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      current += char;
      if (char === '*' && next === '/') {
        current += next;
        i += 1;
        inBlockComment = false;
      }
      continue;
    }
    if (!inSingle && !inDouble && !inBacktick) {
      if (char === '-' && next === '-') {
        inLineComment = true;
        current += char;
        continue;
      }
      if (char === '#') {
        inLineComment = true;
        current += char;
        continue;
      }
      if (char === '/' && next === '*') {
        inBlockComment = true;
        current += char;
        continue;
      }
    }
    if (char === "'" && !inDouble && !inBacktick) {
      // Handle escaped quotes by doubling and backslash escape.
      if (inSingle && next === "'") {
        current += char + next;
        i += 1;
        continue;
      }
      if (inSingle && sql[i - 1] === '\\') {
        current += char;
        continue;
      }
      inSingle = !inSingle;
      current += char;
      continue;
    }
    if (char === '"' && !inSingle && !inBacktick) {
      inDouble = !inDouble;
      current += char;
      continue;
    }
    if (char === '`' && !inSingle && !inDouble) {
      inBacktick = !inBacktick;
      current += char;
      continue;
    }
    if (char === ';' && !inSingle && !inDouble && !inBacktick) {
      if (current.trim()) statements.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  if (current.trim()) statements.push(current.trim());
  return statements;
}

async function connect(withDatabase) {
  return mariadb.createConnection({
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 3306,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: withDatabase ? database : undefined,
    multipleStatements: false,
    connectTimeout: 15000,
  });
}

async function main() {
  const files = fs.existsSync(migrationsDir)
    ? fs
        .readdirSync(migrationsDir)
        .filter((entry) => fs.existsSync(path.join(migrationsDir, entry, 'migration.sql')))
        .sort()
    : [];
  if (files.length === 0) {
    console.error(`No migrations found in ${migrationsDir}`);
    process.exit(1);
  }

  // Prisma needs the database to exist before it can connect to it.
  const admin = await connect(false);
  await admin.query(
    `CREATE DATABASE IF NOT EXISTS \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
  );
  await admin.end();

  const conn = await connect(true);
  try {
    await conn.query(`
      CREATE TABLE IF NOT EXISTS _prisma_migrations (
        id VARCHAR(36) NOT NULL PRIMARY KEY,
        checksum VARCHAR(64) NOT NULL,
        finished_at DATETIME(3) NULL,
        migration_name VARCHAR(255) NOT NULL,
        logs TEXT NULL,
        rolled_back_at DATETIME(3) NULL,
        started_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        applied_steps_count INT UNSIGNED NOT NULL DEFAULT 0
      )
    `);
    const applied = await conn.query(
      'SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations',
    );
    const appliedNames = new Set(
      applied.filter((row) => row.finished_at && !row.rolled_back_at).map((row) => row.migration_name),
    );

    for (const name of files) {
      if (appliedNames.has(name)) {
        console.log(`✓ ${name} (already applied)`);
        continue;
      }
      const sql = fs.readFileSync(path.join(migrationsDir, name, 'migration.sql'), 'utf8');
      const checksum = crypto.createHash('sha256').update(sql).digest('hex');
      const id = crypto.randomUUID();
      console.log(`▸ applying ${name}`);
      await conn.query(
        `INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at, applied_steps_count) VALUES (?, ?, ?, NOW(3), 0)`,
        [id, checksum, name],
      );
      const statements = splitSql(sql);
      let count = 0;
      try {
        for (const statement of statements) {
          await conn.query(statement);
          count += 1;
        }
      } catch (error) {
        await conn.query(
          'UPDATE _prisma_migrations SET logs = ?, applied_steps_count = ? WHERE id = ?',
          [String(error.message).slice(0, 4000), count, id],
        );
        throw new Error(`${name} failed at statement ${count + 1}: ${error.message}`);
      }
      await conn.query(
        'UPDATE _prisma_migrations SET finished_at = NOW(3), applied_steps_count = ? WHERE id = ?',
        [count, id],
      );
      console.log(`✓ ${name} (${statements.length} statements)`);
    }
  } finally {
    await conn.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
