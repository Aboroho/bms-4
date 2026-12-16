#!/usr/bin/env node
/**
 * Prepares the dedicated integration-test database without dropping the
 * database. Existing data is cleared only when TEST_DB_RESET_CONFIRM exactly
 * names the target; a missing database is created empty.
 */
import { execSync } from 'node:child_process';
import { config } from 'dotenv';
import mariadb from 'mariadb';

config({ path: '.env.test' });
config({ path: '.env' });

const baseUrl = process.env.DATABASE_URL ?? 'mysql://bms:bmspass@127.0.0.1:3306/bms_test';
const parsed = new URL(baseUrl);
const testDatabase = process.env.TEST_DB_NAME ?? 'bms_test';
if (!/^[A-Za-z0-9_]+$/.test(testDatabase) || !/test/i.test(testDatabase)) {
  throw new Error('TEST_DB_NAME must be a safe database identifier containing "test".');
}
const localHosts = new Set(['localhost', '127.0.0.1', '::1']);
if (!localHosts.has(parsed.hostname.toLowerCase()) && process.env.ALLOW_REMOTE_TEST_DATABASE !== 'YES') {
  throw new Error('Refusing to create or clear a non-local test database without ALLOW_REMOTE_TEST_DATABASE=YES.');
}

const admin = mariadb.createPool({
  host: parsed.hostname,
  port: parsed.port ? Number(parsed.port) : 3306,
  user: decodeURIComponent(parsed.username),
  password: decodeURIComponent(parsed.password),
  connectionLimit: 1,
});
const connection = await admin.getConnection();
try {
  const engines = await connection.query('SHOW ENGINES');
  const defaultEngine = await connection.query("SHOW VARIABLES LIKE 'default_storage_engine'");
  const supportsTransactionalInnoDB = engines.some(
    (engine) => engine.Engine === 'InnoDB' && ['YES', 'DEFAULT'].includes(engine.Support) && engine.Transactions === 'YES',
  );
  if (!supportsTransactionalInnoDB || String(defaultEngine[0]?.Value).toLowerCase() !== 'innodb') {
    const configuredEngine = defaultEngine[0]?.Value ?? 'unknown';
    throw new Error(
      `Integration tests require InnoDB as the default storage engine (found ${configuredEngine}); ` +
      `refusing to modify ${testDatabase}.`,
    );
  }

  const existing = await connection.query(
    'SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?',
    [testDatabase],
  );
  if (existing.length > 0 && process.env.TEST_DB_RESET_CONFIRM !== testDatabase) {
    throw new Error(`Database ${testDatabase} already exists. Set TEST_DB_RESET_CONFIRM=${testDatabase} to clear its rows and use it for tests.`);
  }
  await connection.query(`CREATE DATABASE IF NOT EXISTS \`${testDatabase}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  if (existing.length > 0) {
    const testUrl = new URL(baseUrl);
    testUrl.pathname = `/${testDatabase}`;
    execSync('node scripts/clear-database-data.mjs', {
      stdio: 'inherit',
      env: {
        ...process.env,
        DATABASE_URL: testUrl.toString(),
        RESET_DATABASE_NAME: testDatabase,
        ALLOW_TEST_DATABASE_RESET: 'YES',
        ...(localHosts.has(parsed.hostname.toLowerCase()) ? {} : { ALLOW_REMOTE_DATABASE_RESET: 'YES' }),
      },
    });
  }
} finally {
  connection.release();
  await admin.end();
}

const testUrl = new URL(baseUrl);
testUrl.pathname = `/${testDatabase}`;
const testDatabaseUrl = testUrl.toString();
execSync('bash scripts/with-engines.sh npx prisma db push --skip-generate --accept-data-loss', {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: testDatabaseUrl },
});
execSync('node scripts/ensure-inventory-line-constraint.mjs', {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: testDatabaseUrl },
});
console.log(`Test database prepared: ${testDatabase} (database retained; no DROP DATABASE was run).`);
