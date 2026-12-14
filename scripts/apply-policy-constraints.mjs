#!/usr/bin/env node
/**
 * Applies the database-level invariants the new inventory policy requires.
 *
 * MySQL 5.7 accepts a `CHECK` constraint and then silently ignores it, so a
 * CHECK here would be a comforting lie — and a UNIQUE key over a nullable
 * generated column only rejects the *second* bad row (a lone NULL is distinct).
 * The mechanism that actually works on 5.7 is a STORED generated column with a
 * `NOT NULL` constraint: the expression yields a value for valid rows and NULL
 * for invalid ones, so 5.7 rejects the insert with ER_BAD_NULL_ERROR.
 *
 * Invariants:
 *   1. BusinessBalance may only hold the three business-wide buckets.
 *   2. StoreBalance may never hold a business-wide bucket.
 *   3. InventoryMovement.quantity is always positive.
 *
 * Idempotent: safe to run on every deploy. Drops any earlier guard columns.
 */
import mariadb from 'mariadb';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set.');
  process.exit(1);
}
const parsed = new URL(url);
const pool = mariadb.createPool({
  host: parsed.hostname,
  port: Number(parsed.port || 3306),
  user: decodeURIComponent(parsed.username),
  password: decodeURIComponent(parsed.password),
  database: parsed.pathname.slice(1),
  connectionLimit: 1,
  multipleStatements: false,
});

const BUSINESS = "'NULL','IN_AIR','LOST_IN_AIR'";

/** column name, table, expression yielding a value for valid rows and NULL otherwise */
const guards = [
  { table: 'BusinessBalance', column: 'scopeGuard', expression: `CASE WHEN bucket IN (${BUSINESS}) THEN 1 END` },
  { table: 'StoreBalance', column: 'scopeGuard', expression: `CASE WHEN bucket IN (${BUSINESS}) THEN NULL ELSE 1 END` },
  { table: 'InventoryMovement', column: 'quantityGuard', expression: 'CASE WHEN quantity > 0 THEN 1 END' },
];

/** The nullable/UNIQUE variant this script previously created. */
const legacy = [
  { table: 'BusinessBalance', column: 'scopeGuard', key: 'uq_business_scope_guard' },
  { table: 'StoreBalance', column: 'scopeGuard', key: 'uq_store_scope_guard' },
  { table: 'InventoryMovement', column: 'quantityGuard', key: 'uq_movement_positive' },
];

const conn = await pool.getConnection();
try {
  // Remove the ineffective guards from the first attempt, if present.
  for (const item of legacy) {
    const [row] = await conn.query(
      `SELECT IS_NULLABLE FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
      [item.table, item.column],
    );
    if (row && row.IS_NULLABLE === 'YES') {
      await conn.query(`ALTER TABLE ${item.table} DROP INDEX ${item.key}`).catch(() => {});
      await conn.query(`ALTER TABLE ${item.table} DROP COLUMN ${item.column}`);
      console.log(`• removed ineffective ${item.table}.${item.column}`);
    }
  }

  for (const guard of guards) {
    const [row] = await conn.query(
      `SELECT IS_NULLABLE FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
      [guard.table, guard.column],
    );
    if (row && row.IS_NULLABLE === 'NO') {
      console.log(`• ${guard.table}.${guard.column} already enforced`);
      continue;
    }
    if (row) {
      await conn.query(`ALTER TABLE ${guard.table} DROP COLUMN ${guard.column}`);
    }
    await conn.query(
      `ALTER TABLE ${guard.table}
         ADD COLUMN ${guard.column} TINYINT
         GENERATED ALWAYS AS (${guard.expression}) STORED NOT NULL`,
    );
    console.log(`• ${guard.table}.${guard.column} enforcing`);
  }
  console.log('Policy constraints applied.');
} finally {
  conn.release();
  await pool.end();
}
