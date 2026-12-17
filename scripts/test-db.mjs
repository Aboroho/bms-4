#!/usr/bin/env node
/**
 * Prepares the dedicated integration-test database without dropping the
 * database. Existing data is cleared only when TEST_DB_RESET_CONFIRM exactly
 * names the target; a missing database is created empty.
 */
import { execSync } from 'node:child_process';
import { Client } from 'pg';
import { loadEnv } from './env.mjs';

loadEnv(['.env.test', '.env']);
const baseUrl = process.env.DATABASE_URL ?? 'postgresql://bms:bmspass@127.0.0.1:5432/bms_test?schema=public';
const parsed = new URL(baseUrl);
if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
  throw new Error('Integration tests require a PostgreSQL DATABASE_URL.');
}
const configuredName = process.env.TEST_DB_NAME;
const pathName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
const testDatabase = configuredName ?? (pathName || 'bms_test');
if (!/^[A-Za-z0-9_]+$/.test(testDatabase) || !/test/i.test(testDatabase)) {
  throw new Error('TEST_DB_NAME must be a safe database identifier containing "test".');
}
const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
const localHosts = new Set(['localhost', '127.0.0.1', '::1']);
if (!localHosts.has(host) && process.env.ALLOW_REMOTE_TEST_DATABASE !== 'YES') {
  throw new Error('Refusing to create or clear a non-local test database without ALLOW_REMOTE_TEST_DATABASE=YES.');
}

const adminUrl = new URL(baseUrl);
adminUrl.pathname = '/postgres';
adminUrl.searchParams.delete('schema');
const admin = new Client({ connectionString: adminUrl.toString(), connectionTimeoutMillis: 10_000, application_name: 'bms-test-db-setup' });
const quoteIdentifier = (name) => `"${String(name).replace(/"/g, '""')}"`;
let exists = false;
try {
  await admin.connect();
  const existing = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [testDatabase]);
  exists = existing.rowCount > 0;
  if (exists && process.env.TEST_DB_RESET_CONFIRM !== testDatabase) {
    throw new Error(`Database ${testDatabase} already exists. Set TEST_DB_RESET_CONFIRM=${testDatabase} to clear its rows and use it for tests.`);
  }
  if (!exists) await admin.query(`CREATE DATABASE ${quoteIdentifier(testDatabase)}`);
} finally {
  await admin.end();
}

const testUrl = new URL(baseUrl);
testUrl.pathname = `/${testDatabase}`;
const testDatabaseUrl = testUrl.toString();
if (exists) {
  execSync('node scripts/clear-database-data.mjs', {
    stdio: 'inherit',
    env: {
      ...process.env,
      DATABASE_URL: testDatabaseUrl,
      RESET_DATABASE_NAME: testDatabase,
      ALLOW_TEST_DATABASE_RESET: 'YES',
      ...(localHosts.has(host) ? {} : { ALLOW_REMOTE_DATABASE_RESET: 'YES' }),
    },
  });
}

execSync('npx prisma db push --skip-generate --accept-data-loss', {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: testDatabaseUrl },
});
execSync('node scripts/ensure-inventory-line-constraint.mjs', {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: testDatabaseUrl },
});
console.log(`PostgreSQL test database prepared: ${testDatabase} (database retained; no DROP DATABASE was run).`);
