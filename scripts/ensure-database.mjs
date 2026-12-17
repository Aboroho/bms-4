#!/usr/bin/env node
/**
 * Ensure the PostgreSQL database named in DATABASE_URL exists before applying
 * the fresh-schema migration. This never drops or resets an existing database.
 */
import { Client } from 'pg';
import { loadEnv } from './env.mjs';

loadEnv();

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL is required before creating or migrating a database.');

const targetUrl = new URL(connectionString);
if (targetUrl.protocol !== 'postgres:' && targetUrl.protocol !== 'postgresql:') {
  throw new Error('Database creation requires a PostgreSQL DATABASE_URL.');
}

const databaseName = decodeURIComponent(targetUrl.pathname.replace(/^\/+/, ''));
if (!databaseName || databaseName.includes('\0')) {
  throw new Error('DATABASE_URL must include a valid PostgreSQL database name.');
}
if (['postgres', 'template0', 'template1'].includes(databaseName.toLowerCase())) {
  throw new Error(`Refusing to migrate PostgreSQL system database ${databaseName}; choose the application database in DATABASE_URL.`);
}

async function main() {
  const target = new Client({
    connectionString,
    connectionTimeoutMillis: 10_000,
    application_name: 'bms-database-exists-check',
  });
  try {
    await target.connect();
    await target.end();
    console.log(`PostgreSQL database ${databaseName} already exists.`);
    return;
  } catch (error) {
    await target.end().catch(() => undefined);
    if (error?.code !== '3D000') throw error;
  }

  const maintenanceUrl = new URL(connectionString);
  maintenanceUrl.pathname = '/postgres';
  maintenanceUrl.searchParams.delete('schema');
  const maintenance = new Client({
    connectionString: maintenanceUrl.toString(),
    connectionTimeoutMillis: 10_000,
    application_name: 'bms-database-bootstrap',
  });
  const quoteIdentifier = (name) => `"${name.replace(/"/g, '""')}"`;

  try {
    await maintenance.connect();
    const existing = await maintenance.query('SELECT 1 FROM pg_database WHERE datname = $1', [databaseName]);
    if (existing.rowCount === 0) {
      await maintenance.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`);
    }
    console.log(`PostgreSQL database ${databaseName} is ready.`);
  } catch (error) {
    const code = error?.code;
    if (code === '42501') {
      throw new Error(
        `Cannot create PostgreSQL database ${databaseName}: the DATABASE_URL role needs CREATEDB. Create it with a database administrator, then rerun npm run db:migrate.`,
        { cause: error },
      );
    }
    if (code === '42P04') {
      // Another migration process created the database after our existence check.
      console.log(`PostgreSQL database ${databaseName} was created by another process.`);
    } else {
      throw error;
    }
  } finally {
    await maintenance.end().catch(() => undefined);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
