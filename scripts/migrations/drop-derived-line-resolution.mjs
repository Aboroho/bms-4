import 'dotenv/config';
import mariadb from 'mariadb';

/**
 * One-time, idempotent cleanup of the obsolete derived order warning column.
 * The value was recomputed from line statuses and did not contain business
 * history. All order/line/status history tables remain untouched.
 */
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required to run the order schema cleanup.');
}

const url = new URL(databaseUrl);
const connection = await mariadb.createConnection({
  host: url.hostname,
  port: Number(url.port || 3306),
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  database: decodeURIComponent(url.pathname.replace(/^\//, '')),
  connectTimeout: 10_000,
});

try {
  const columns = await connection.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Order' AND COLUMN_NAME = 'lineResolutionNeeded'`,
  );
  if (columns.length === 0) {
    console.log('Order.lineResolutionNeeded is already absent; no cleanup needed.');
  } else {
    await connection.query('ALTER TABLE `Order` DROP COLUMN `lineResolutionNeeded`');
    console.log('Removed obsolete Order.lineResolutionNeeded; status and outcome history were retained.');
  }
} finally {
  await connection.end();
}
