#!/usr/bin/env node
/**
 * Prepares the dedicated test database (bms_test by default).
 *
 * Drops and recreates every table from the baseline migration, then applies the
 * production seed with fixed test credentials so integration tests can sign in.
 * Integration tests truncate their own tables between runs.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mariadb from 'mariadb';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');

const baseUrl = process.env.DATABASE_URL ?? 'mysql://bms:bmspass@127.0.0.1:3306/bms';
const parsed = new URL(baseUrl);
const testDatabase = process.env.TEST_DB_NAME ?? 'bms_test';
const testUrl = `${parsed.protocol}//${parsed.username}:${parsed.password}@${parsed.hostname}:${parsed.port ?? 3306}/${testDatabase}`;

const pool = mariadb.createPool({
  host: parsed.hostname,
  port: parsed.port ? Number(parsed.port) : 3306,
  user: decodeURIComponent(parsed.username),
  password: decodeURIComponent(parsed.password),
  connectionLimit: 1,
});
const connection = await pool.getConnection();
await connection.query(`DROP DATABASE IF EXISTS \`${testDatabase}\``);
await connection.query(`CREATE DATABASE \`${testDatabase}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
connection.release();
await pool.end();

const env = {
  ...process.env,
  DATABASE_URL: testUrl,
  ADMIN_EMAIL: 'admin@test.local',
  ADMIN_PASSWORD: 'TestPassword123!',
  ADMIN_NAME: 'Test Administrator',
  ADMIN_USERNAME: 'testadmin',
};
console.log(`Preparing test database ${testDatabase}`);
execFileSync(process.execPath, [path.join(root, 'scripts', 'migrate.mjs')], { stdio: 'inherit', env });
execFileSync(process.execPath, [path.join(root, 'scripts', 'run-ts.mjs'), 'prisma/seed.ts'], { stdio: 'inherit', env });
console.log(`Test database ready: ${testUrl}`);
