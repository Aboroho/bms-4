import pg from 'pg';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import crypto from 'node:crypto';
const url = process.env.DATABASE_URL;
const dir = 'prisma/migrations';
const migrations = readdirSync(dir).filter(n => !n.startsWith('.') && n !== 'migration_lock.toml').sort();
const client = new pg.Client({ connectionString: url });
await client.connect();
await client.query(`CREATE TABLE IF NOT EXISTS _prisma_migrations (
  id VARCHAR(36) PRIMARY KEY, checksum VARCHAR(64) NOT NULL, finished_at TIMESTAMPTZ,
  migration_name VARCHAR(255) NOT NULL, logs TEXT, rolled_back_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(), applied_steps_count INTEGER NOT NULL DEFAULT 0)`);
for (const name of migrations) {
  const p = join(dir, name, 'migration.sql');
  if (!existsSync(p)) continue;
  const already = await client.query('SELECT 1 FROM _prisma_migrations WHERE migration_name = $1', [name]);
  if (already.rowCount > 0) { console.log('skip', name); continue; }
  const sql = readFileSync(p, 'utf8');
  await client.query('BEGIN');
  try {
    await client.query(sql);
    await client.query('INSERT INTO _prisma_migrations (id, checksum, migration_name) VALUES ($1,$2,$3)', [crypto.randomUUID(), 'audit', name]);
    await client.query('COMMIT');
    console.log('applied', name);
  } catch (e) { await client.query('ROLLBACK'); console.error('FAIL', name, e.message); process.exit(1); }
}
await client.end();
