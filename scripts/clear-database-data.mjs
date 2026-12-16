#!/usr/bin/env node
import mariadb from 'mariadb';
import { loadEnv } from './env.mjs';

loadEnv();
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required to clear database rows.');

const url = new URL(databaseUrl);
const database = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
if (!database) throw new Error('DATABASE_URL must include a database name.');
if (process.env.RESET_DATABASE_NAME !== database) {
  throw new Error(`Refusing to clear database rows: set RESET_DATABASE_NAME=${database} to confirm the exact target.`);
}
if (['information_schema', 'mysql', 'performance_schema', 'sys'].includes(database.toLowerCase())) {
  throw new Error(`Refusing to clear system database ${database}.`);
}
const localHosts = new Set(['localhost', '127.0.0.1', '::1']);
if (!localHosts.has(url.hostname.toLowerCase()) && process.env.ALLOW_REMOTE_DATABASE_RESET !== 'YES') {
  throw new Error('Refusing to clear a non-local database without ALLOW_REMOTE_DATABASE_RESET=YES.');
}
if (database.toLowerCase().startsWith('bms_test') && process.env.ALLOW_TEST_DATABASE_RESET !== 'YES') {
  throw new Error('Refusing to clear a test database without ALLOW_TEST_DATABASE_RESET=YES.');
}

const connection = await mariadb.createConnection({
  host: url.hostname,
  port: Number(url.port || 3306),
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  database,
  connectTimeout: 10_000,
});

const quoteIdentifier = (name) => `\`${String(name).replace(/`/g, '``')}\``;
try {
  const tables = await connection.query(
    `SELECT TABLE_NAME FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'
     ORDER BY TABLE_NAME`,
  );
  await connection.query('SET FOREIGN_KEY_CHECKS = 0');
  await connection.beginTransaction();
  let deletedRows = 0;
  try {
    for (const row of tables) {
      const tableName = String(row.TABLE_NAME);
      const result = await connection.query(`DELETE FROM ${quoteIdentifier(tableName)}`);
      deletedRows += Number(result.affectedRows ?? 0);
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    await connection.query('SET FOREIGN_KEY_CHECKS = 1');
  }
  console.log(`Cleared ${deletedRows} row(s) from ${tables.length} table(s) in database ${database}; database and schema were preserved.`);
} finally {
  await connection.end();
}
