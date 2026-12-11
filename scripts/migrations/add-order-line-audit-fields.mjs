import 'dotenv/config';
import mariadb from 'mariadb';

/**
 * Add nullable quantity references to existing status-history rows without
 * rewriting or deleting audit data. Older events intentionally remain null.
 * The guarded db push can then apply the same additive schema to fresh DBs.
 */
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required to add order-line audit fields.');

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
  const tables = await connection.query(
    `SELECT TABLE_NAME FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'OrderStatusHistory'`,
  );
  if (tables.length === 0) {
    console.log('OrderStatusHistory does not exist yet; Prisma will create it with the current schema.');
  } else {
    const columns = await connection.query(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'OrderStatusHistory'`,
    );
    const existingColumns = new Set(columns.map((column) => column.COLUMN_NAME));
    if (!existingColumns.has('orderLineId')) {
      await connection.query('ALTER TABLE `OrderStatusHistory` ADD COLUMN `orderLineId` VARCHAR(30) NULL');
      console.log('Added nullable OrderStatusHistory.orderLineId; existing audit rows are unchanged.');
    }
    if (!existingColumns.has('quantity')) {
      await connection.query('ALTER TABLE `OrderStatusHistory` ADD COLUMN `quantity` INT NULL');
      console.log('Added nullable OrderStatusHistory.quantity; existing audit rows are unchanged.');
    }

    const indexes = await connection.query(
      `SELECT INDEX_NAME FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'OrderStatusHistory'
       GROUP BY INDEX_NAME`,
    );
    const indexName = 'OrderStatusHistory_orderId_orderLineId_createdAt_idx';
    if (!indexes.some((index) => index.INDEX_NAME === indexName)) {
      await connection.query(
        'CREATE INDEX `OrderStatusHistory_orderId_orderLineId_createdAt_idx` ON `OrderStatusHistory` (`orderId`, `orderLineId`, `createdAt`)',
      );
      console.log(`Added ${indexName}.`);
    }
  }
} finally {
  await connection.end();
}
