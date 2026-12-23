#!/usr/bin/env node
/**
 * Prepares the dedicated integration-test database without dropping the
 * database. An existing test database is reset only when TEST_DB_RESET_CONFIRM
 * exactly names the target; reset drops and recreates its public schema so the
 * checked-in migrations (including database-only triggers) are applied cleanly.
 * This exact-name guard is not user/operator authorization: use only a target
 * explicitly approved as disposable. Never run this destructive setup in production.
 */
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { loadEnv } from './env.mjs';

loadEnv(['.env.test', '.env']);
if (process.env.NODE_ENV === 'production') {
  throw new Error('Refusing to prepare or reset the integration-test database in production.');
}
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
  throw new Error('Refusing to create or reset a non-local test database without ALLOW_REMOTE_TEST_DATABASE=YES.');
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
    throw new Error(`Database ${testDatabase} already exists. Set TEST_DB_RESET_CONFIRM=${testDatabase} to reset its public schema and use it for tests.`);
  }
  if (!exists) await admin.query(`CREATE DATABASE ${quoteIdentifier(testDatabase)}`);
} finally {
  await admin.end();
}

const testUrl = new URL(baseUrl);
testUrl.pathname = `/${testDatabase}`;
const testDatabaseUrl = testUrl.toString();
if (exists) {
  const testDatabaseClient = new Client({
    connectionString: testDatabaseUrl,
    connectionTimeoutMillis: 10_000,
    application_name: 'bms-test-db-reset',
  });
  try {
    await testDatabaseClient.connect();
    await testDatabaseClient.query('DROP SCHEMA IF EXISTS public CASCADE');
    await testDatabaseClient.query('CREATE SCHEMA public');
  } finally {
    await testDatabaseClient.end();
  }
}

execSync('npx prisma migrate deploy', {
  stdio: 'inherit',
  env: {
    ...process.env,
    DATABASE_URL: testDatabaseUrl,
    PRISMA_CLI_QUERY_ENGINE_TYPE: process.env.PRISMA_CLI_QUERY_ENGINE_TYPE ?? 'client',
    // Offline WASM-backed schema-engine replacement (see scripts/schema-engine.mjs).
    PRISMA_SCHEMA_ENGINE_BINARY:
      process.env.PRISMA_SCHEMA_ENGINE_BINARY ?? fileURLToPath(new URL('./schema-engine.mjs', import.meta.url)),
  },
});
execSync('node scripts/ensure-inventory-line-constraint.mjs', {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: testDatabaseUrl },
});
console.log(`PostgreSQL test database prepared: ${testDatabase} (database retained; no DROP DATABASE was run).`);
