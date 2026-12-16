#!/usr/bin/env node
/**
 * Recreates the dedicated test database and pushes the Prisma schema to it.
 * Starting clean keeps one-time data migrations independent of leftovers from
 * an interrupted prior integration run. Uses the same offline engine shim as
 * the development database.
 */
import { execSync } from 'node:child_process';
import { config } from 'dotenv';
import mariadb from 'mariadb';

// Match the integration-test Vitest setup, while allowing explicit shell env to win.
config({ path: '.env.test' });
config({ path: '.env' });

const baseUrl = process.env.DATABASE_URL ?? 'mysql://bms:bmspass@127.0.0.1:3306/bms_test';
const parsed = new URL(baseUrl);
const testDatabase = process.env.TEST_DB_NAME ?? 'bms_test';
if (!/^[A-Za-z0-9_]+$/.test(testDatabase) || !/test/i.test(testDatabase)) {
  throw new Error('TEST_DB_NAME must be a safe database identifier containing "test".');
}

const pool = mariadb.createPool({
  host: parsed.hostname,
  port: parsed.port ? Number(parsed.port) : 3306,
  user: decodeURIComponent(parsed.username),
  password: decodeURIComponent(parsed.password),
  connectionLimit: 1,
});
const connection = await pool.getConnection();
const engines = await connection.query('SHOW ENGINES');
const defaultEngine = await connection.query("SHOW VARIABLES LIKE 'default_storage_engine'");
const supportsTransactionalInnoDB = engines.some(
  (engine) => engine.Engine === 'InnoDB' && ['YES', 'DEFAULT'].includes(engine.Support) && engine.Transactions === 'YES',
);
if (!supportsTransactionalInnoDB || String(defaultEngine[0]?.Value).toLowerCase() !== 'innodb') {
  const configuredEngine = defaultEngine[0]?.Value ?? 'unknown';
  connection.release();
  await pool.end();
  throw new Error(
    `Integration tests require InnoDB as the default storage engine (found ${configuredEngine}); ` +
    `refusing to recreate ${testDatabase} because this server cannot provide the transactions, row locks, and foreign-key actions under test.`,
  );
}
await connection.query(`DROP DATABASE IF EXISTS \`${testDatabase}\``);
await connection.query(`CREATE DATABASE \`${testDatabase}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
connection.release();
await pool.end();

const testUrl = `mysql://${parsed.username}:${parsed.password}@${parsed.hostname}:${parsed.port ?? 3306}/${testDatabase}`;
console.log(`Preparing test database ${testDatabase}`);
execSync('node scripts/migrations/drop-derived-line-resolution.mjs', {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: testUrl },
});
execSync('node scripts/migrations/add-order-line-audit-fields.mjs', {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: testUrl },
});
execSync('node scripts/migrations/add-return-delivery-allocation-fields.mjs', {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: testUrl },
});
execSync('node scripts/migrations/replace-on-hand-with-available.mjs', {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: testUrl },
});
execSync('bash scripts/with-engines.sh npx prisma db push --skip-generate --accept-data-loss', {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: testUrl },
});
execSync('node scripts/migrations/add-movement-line-check.mjs', {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: testUrl },
});
execSync('node scripts/migrations/reconcile-courier-payments.mjs', {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: testUrl },
});
execSync('node scripts/migrations/add-inventory-rack-permissions.mjs', {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: testUrl },
});
console.log(`Test database ready: ${testUrl}`);
