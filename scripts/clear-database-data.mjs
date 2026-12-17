#!/usr/bin/env node
import { Client } from 'pg';
import { loadEnv } from './env.mjs';

loadEnv();
if (process.env.NODE_ENV === 'production') {
  throw new Error('Refusing to clear database rows in production.');
}
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required to clear database rows.');
const url = new URL(databaseUrl);
if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
  throw new Error('Database row clearing requires a PostgreSQL DATABASE_URL.');
}

const database = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
if (!database) throw new Error('DATABASE_URL must include a database name.');
if (process.env.RESET_DATABASE_NAME !== database) {
  throw new Error(`Refusing to clear database rows: set RESET_DATABASE_NAME=${database} to confirm the exact target.`);
}
if (['postgres', 'template0', 'template1'].includes(database.toLowerCase())) {
  throw new Error(`Refusing to clear system database ${database}.`);
}
const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
const localHosts = new Set(['localhost', '127.0.0.1', '::1']);
if (!localHosts.has(host) && process.env.ALLOW_REMOTE_DATABASE_RESET !== 'YES') {
  throw new Error('Refusing to clear a non-local database without ALLOW_REMOTE_DATABASE_RESET=YES.');
}
if (database.toLowerCase().startsWith('bms_test') && process.env.ALLOW_TEST_DATABASE_RESET !== 'YES') {
  throw new Error('Refusing to clear a test database without ALLOW_TEST_DATABASE_RESET=YES.');
}

const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 10_000, application_name: 'bms-clear-database' });
const quoteIdentifier = (name) => `"${String(name).replace(/"/g, '""')}"`;
try {
  await client.connect();
  const tables = await client.query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       AND table_name <> '_prisma_migrations'
     ORDER BY table_name`,
  );
  if (tables.rowCount > 0) {
    const names = tables.rows.map((row) => `public.${quoteIdentifier(row.table_name)}`);
    await client.query('BEGIN');
    try {
      await client.query(`TRUNCATE TABLE ${names.join(', ')} RESTART IDENTITY CASCADE`);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }
  console.log(
    `Cleared application rows from ${tables.rowCount} table(s) in PostgreSQL database ${database}; ` +
      'the database, schema, and Prisma migration history were preserved.',
  );
} finally {
  await client.end();
}
