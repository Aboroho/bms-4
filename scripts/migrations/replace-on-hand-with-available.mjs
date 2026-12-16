import 'dotenv/config';
import mariadb from 'mariadb';

/**
 * Renames the legacy ON_HAND bucket value to AVAILABLE without changing any
 * quantities. Legacy ON_HAND already held the unreserved, sellable quantity;
 * BOOKED is a separate stored bucket, so physical on-hand becomes Available +
 * Booked.
 *
 * This runs before Prisma db push. It adds AVAILABLE while keeping ON_HAND
 * valid, then rewrites the balance and movement rows transactionally. Prisma
 * db push removes the obsolete enum member afterward. Every step is safe to
 * retry if the schema push is interrupted.
 */
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required to migrate inventory buckets.');

const url = new URL(databaseUrl);
const connection = await mariadb.createConnection({
  host: url.hostname,
  port: Number(url.port || 3306),
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  database: decodeURIComponent(url.pathname.replace(/^\/+/, '')),
  connectTimeout: 10_000,
});

const requiredBucketColumns = [
  ['InventoryBalance', 'bucket'],
  ['InventoryMovement', 'sourceBucket'],
  ['InventoryMovement', 'destinationBucket'],
];
const optionalAdjustmentColumns = [
  ['InventoryAdjustmentLine', 'sourceBucket'],
  ['InventoryAdjustmentLine', 'destinationBucket'],
];

function valuesFromEnum(columnType) {
  if (!/^enum\(/i.test(columnType)) throw new Error(`Expected an enum column, got ${columnType}.`);
  return [...columnType.matchAll(/'((?:[^']|'')*)'/g)].map((match) => match[1].replaceAll("''", "'"));
}

function quoteEnumValue(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

function updateStatement([table, column]) {
  return 'UPDATE `' + table + '` SET `' + column + '` = \'AVAILABLE\' WHERE `' + column + '` = \'ON_HAND\'';
}

try {
  const columns = await connection.query(
    `SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND ((TABLE_NAME = 'InventoryBalance' AND COLUMN_NAME = 'bucket')
         OR (TABLE_NAME = 'InventoryMovement' AND COLUMN_NAME IN ('sourceBucket', 'destinationBucket'))
         OR (TABLE_NAME = 'InventoryAdjustmentLine' AND COLUMN_NAME IN ('sourceBucket', 'destinationBucket')))`,
  );
  const columnInfo = new Map(columns.map((column) => [`${column.TABLE_NAME}.${column.COLUMN_NAME}`, column]));

  // A newly created database has no inventory schema yet; let the following
  // Prisma db push create it. A partially present ledger is not safe to guess at.
  if (columns.length === 0) {
    console.log('No inventory ledger schema found; bucket migration skipped.');
  } else {
    const requiredKeys = requiredBucketColumns.map(([table, column]) => `${table}.${column}`);
    const missingRequired = requiredKeys.filter((key) => !columnInfo.has(key));
    if (missingRequired.length > 0) {
      throw new Error(`Inventory bucket columns are missing: ${missingRequired.join(', ')}. Run the existing schema migrations first.`);
    }

    const adjustmentKeys = optionalAdjustmentColumns.map(([table, column]) => `${table}.${column}`);
    const adjustmentColumnsPresent = adjustmentKeys.filter((key) => columnInfo.has(key));
    if (adjustmentColumnsPresent.length !== 0 && adjustmentColumnsPresent.length !== adjustmentKeys.length) {
      throw new Error('InventoryAdjustmentLine has only one bucket column; refusing to partially migrate adjustment history.');
    }
    const bucketColumns = [
      ...requiredBucketColumns,
      ...(adjustmentColumnsPresent.length > 0 ? optionalAdjustmentColumns : []),
    ];

    const legacyBucketColumns = [];
    // Add the new enum member without removing ON_HAND yet: rows still using
    // the old value must remain valid until the following data transaction commits.
    for (const [table, column] of bucketColumns) {
      const info = columnInfo.get(`${table}.${column}`);
      const enumValues = valuesFromEnum(String(info.COLUMN_TYPE));
      if (enumValues.includes('ON_HAND')) {
        legacyBucketColumns.push([table, column]);
        if (!enumValues.includes('AVAILABLE')) {
          const insertAt = enumValues.indexOf('ON_HAND') + 1;
          enumValues.splice(insertAt, 0, 'AVAILABLE');
          if (info.IS_NULLABLE !== 'NO' || info.COLUMN_DEFAULT !== null) {
            throw new Error(`${table}.${column} has unexpected nullability or a default; refusing to rewrite the enum without preserving its definition.`);
          }
          const enumDefinition = enumValues.map(quoteEnumValue).join(', ');
          await connection.query(
            'ALTER TABLE `' + table + '` MODIFY COLUMN `' + column + '` ENUM(' + enumDefinition + ') NOT NULL',
          );
        }
      } else if (!enumValues.includes('AVAILABLE')) {
        throw new Error(`${table}.${column} has neither ON_HAND nor AVAILABLE; refusing to guess at this schema.`);
      }
    }

    if (legacyBucketColumns.length === 0) {
      console.log('Inventory bucket migration already complete; no ON_HAND enum values remain.');
    } else {
      // Check the natural balance key before renaming: if an interrupted/manual
      // rollout left both buckets present, we must not merge or lose quantities.
      if (legacyBucketColumns.some(([table, column]) => table === 'InventoryBalance' && column === 'bucket')) {
        const conflicts = await connection.query(
          `SELECT COUNT(*) AS count
           FROM InventoryBalance AS oldBalance
           JOIN InventoryBalance AS newBalance
             ON newBalance.stockItemId = oldBalance.stockItemId
             AND newBalance.storeId <=> oldBalance.storeId
             AND newBalance.bucket = 'AVAILABLE'
           WHERE oldBalance.bucket = 'ON_HAND'`,
        );
        if (Number(conflicts[0]?.count ?? 0) > 0) {
          throw new Error('Both ON_HAND and AVAILABLE balance rows exist for a stock item/store. Reconcile those duplicate rows before migrating; no quantities were changed.');
        }
      }

      await connection.beginTransaction();
      const updateResults = [];
      try {
        for (const column of legacyBucketColumns) {
          updateResults.push(await connection.query(updateStatement(column)));
        }
        await connection.commit();
      } catch (error) {
        await connection.rollback();
        throw error;
      }

      const renamed = updateResults.reduce((total, result) => total + Number(result.affectedRows ?? 0), 0);
      console.log(`Inventory bucket migration complete; renamed ${renamed} legacy bucket values. Quantities and movement snapshots were preserved.`);
    }
  }
} finally {
  await connection.end();
}
