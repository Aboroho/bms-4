#!/usr/bin/env node
/**
 * Creates the bms_test database if needed and pushes the Prisma schema to it.
 * Uses the same offline engine shim as the development database.
 */
import { execSync } from 'node:child_process';
import mariadb from 'mariadb';

const baseUrl = process.env.DATABASE_URL ?? 'mysql://bms:bmspass@127.0.0.1:3306/bms';
const parsed = new URL(baseUrl);
const testDatabase = process.env.TEST_DB_NAME ?? 'bms_test';

const pool = mariadb.createPool({
  host: parsed.hostname,
  port: parsed.port ? Number(parsed.port) : 3306,
  user: decodeURIComponent(parsed.username),
  password: decodeURIComponent(parsed.password),
  connectionLimit: 1,
});
const connection = await pool.getConnection();
await connection.query(`CREATE DATABASE IF NOT EXISTS \`${testDatabase}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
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
console.log(`Test database ready: ${testUrl}`);
