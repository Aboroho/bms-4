import { config } from 'dotenv';
import mariadb from 'mariadb';

config({ path: '.env.local' });
config({ path: '.env' });

/**
 * Reconciles legacy courier-payment records against the current one-active-order
 * policy. This is an optional operational repair tool, not part of fresh setup.
 * It is safe to rerun after the current Prisma schema has been pushed.
 */
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required to reconcile courier payments.');

const url = new URL(databaseUrl);
const connection = await mariadb.createConnection({
  host: url.hostname,
  port: Number(url.port || 3306),
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  database: decodeURIComponent(url.pathname.replace(/^\/+/, '')),
  connectTimeout: 10_000,
});

async function requireSchema() {
  const tables = await connection.query(
    `SELECT TABLE_NAME FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME IN ('CourierPayment', 'CourierPaymentUnmatched', 'OrderPaymentAssociation')`,
  );
  const existingTables = new Set(tables.map((row) => String(row.TABLE_NAME)));
  const requiredTables = ['CourierPayment', 'CourierPaymentUnmatched', 'OrderPaymentAssociation'];
  if (!requiredTables.every((table) => existingTables.has(table))) {
    throw new Error('Courier payment tables are missing; run Prisma db push before reconciling courier payments.');
  }

  const columns = await connection.query(
    `SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND ((TABLE_NAME = 'CourierPayment' AND COLUMN_NAME IN ('amount', 'isVerified', 'apiTotalReceived', 'allocatedDeductions', 'unallocatedAmount'))
         OR (TABLE_NAME = 'CourierPaymentUnmatched' AND COLUMN_NAME IN ('consignmentId', 'unmatchedReason'))
         OR (TABLE_NAME = 'OrderPaymentAssociation' AND COLUMN_NAME IN ('orderId', 'activeOrderId', 'isActive', 'matchedBy', 'createdAt', 'replacedAt', 'replacedReason', 'actorName', 'amount', 'allocatedDeduction', 'allocatedDelivery', 'allocatedCod', 'allocatedOther', 'allocatedReturn')))`,
  );
  const existingColumns = new Set(columns.map((row) => `${row.TABLE_NAME}.${row.COLUMN_NAME}`));
  const requiredColumns = [
    'CourierPayment.amount',
    'CourierPayment.isVerified',
    'CourierPayment.apiTotalReceived',
    'CourierPayment.allocatedDeductions',
    'CourierPayment.unallocatedAmount',
    'CourierPaymentUnmatched.consignmentId',
    'CourierPaymentUnmatched.unmatchedReason',
    'OrderPaymentAssociation.orderId',
    'OrderPaymentAssociation.activeOrderId',
    'OrderPaymentAssociation.isActive',
    'OrderPaymentAssociation.matchedBy',
    'OrderPaymentAssociation.createdAt',
    'OrderPaymentAssociation.replacedAt',
    'OrderPaymentAssociation.replacedReason',
    'OrderPaymentAssociation.actorName',
    'OrderPaymentAssociation.amount',
    'OrderPaymentAssociation.allocatedDeduction',
    'OrderPaymentAssociation.allocatedDelivery',
    'OrderPaymentAssociation.allocatedCod',
    'OrderPaymentAssociation.allocatedOther',
    'OrderPaymentAssociation.allocatedReturn',
  ];
  if (!requiredColumns.every((column) => existingColumns.has(column))) {
    throw new Error('Courier reconciliation columns are missing; run Prisma db push before reconciling courier payments.');
  }

  const indexes = await connection.query(
    `SELECT INDEX_NAME FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'OrderPaymentAssociation'
       AND COLUMN_NAME = 'activeOrderId' AND NON_UNIQUE = 0`,
  );
  if (indexes.length === 0) {
    throw new Error('The active-association unique index is missing; run Prisma db push before reconciling courier payments.');
  }
}

try {
  await requireSchema();
  await connection.beginTransaction();

  const verifiedTotals = await connection.query(
    `UPDATE CourierPayment
     SET apiTotalReceived = amount
     WHERE isVerified = 1 AND apiTotalReceived IS NULL`,
  );

  // Keep one active link per order, preferring a manual reconciliation and then
  // the newest row. The id tie-break makes the result deterministic.
  const duplicateAssociations = await connection.query(
    `UPDATE OrderPaymentAssociation AS older
     JOIN OrderPaymentAssociation AS newer
       ON newer.orderId = older.orderId
       AND newer.isActive = 1
       AND older.isActive = 1
       AND (
         (newer.matchedBy = 'MANUAL' AND older.matchedBy <> 'MANUAL')
         OR (
           newer.matchedBy = 'MANUAL'
           AND older.matchedBy = 'MANUAL'
           AND (
             newer.createdAt > older.createdAt
             OR (newer.createdAt = older.createdAt AND newer.id > older.id)
           )
         )
         OR (
           newer.matchedBy <> 'MANUAL'
           AND older.matchedBy <> 'MANUAL'
           AND (
             newer.createdAt > older.createdAt
             OR (newer.createdAt = older.createdAt AND newer.id > older.id)
           )
         )
       )
     SET older.isActive = 0,
         older.replacedAt = COALESCE(older.replacedAt, UTC_TIMESTAMP(3)),
         older.replacedReason = COALESCE(
           older.replacedReason,
           'Duplicate active association deactivated during courier-payment reconciliation migration.'
         ),
         older.actorName = COALESCE(older.actorName, 'System')`,
  );

  const paymentTotals = await connection.query(
    `UPDATE CourierPayment AS payment
     LEFT JOIN (
       SELECT courierPaymentId,
              SUM(amount) AS matchedAmount,
              SUM(
                allocatedDeduction
                + COALESCE(allocatedDelivery, 0)
                + COALESCE(allocatedCod, 0)
                + COALESCE(allocatedOther, 0)
                + COALESCE(allocatedReturn, 0)
              ) AS allocatedDeductions
       FROM OrderPaymentAssociation
       WHERE isActive = 1
       GROUP BY courierPaymentId
     ) AS active ON active.courierPaymentId = payment.id
     SET payment.unallocatedAmount = GREATEST(ROUND(payment.amount - COALESCE(active.matchedAmount, 0), 2), 0),
         payment.allocatedDeductions = COALESCE(active.allocatedDeductions, 0)`,
  );

  const associationKeys = await connection.query(
    `UPDATE OrderPaymentAssociation
     SET activeOrderId = CASE WHEN isActive = 1 THEN orderId ELSE NULL END
     WHERE (isActive = 1 AND (activeOrderId IS NULL OR activeOrderId <> orderId))
        OR (isActive = 0 AND activeOrderId IS NOT NULL)`,
  );

  const duplicates = await connection.query(
    `SELECT COUNT(*) AS total
     FROM (
       SELECT orderId FROM OrderPaymentAssociation
       WHERE isActive = 1
       GROUP BY orderId HAVING COUNT(*) > 1
     ) AS activeDuplicates`,
  );
  const invalidKeys = await connection.query(
    `SELECT COUNT(*) AS total FROM OrderPaymentAssociation
     WHERE (isActive = 1 AND (activeOrderId IS NULL OR activeOrderId <> orderId))
        OR (isActive = 0 AND activeOrderId IS NOT NULL)`,
  );
  const duplicateCount = Number(duplicates[0]?.total ?? 0);
  const invalidKeyCount = Number(invalidKeys[0]?.total ?? 0);
  if (duplicateCount > 0 || invalidKeyCount > 0) {
    throw new Error(`${duplicateCount} duplicate active order(s) and ${invalidKeyCount} invalid active-order key(s) remain; transaction rolled back.`);
  }

  await connection.commit();
  console.log(
    `Courier payment reconciliation is up to date (${Number(verifiedTotals.affectedRows ?? 0)} received total(s) backfilled, ` +
      `${Number(duplicateAssociations.affectedRows ?? 0)} duplicate association(s) deactivated, ` +
      `${Number(paymentTotals.affectedRows ?? 0)} payment total(s) recalculated, ` +
      `${Number(associationKeys.affectedRows ?? 0)} active-order key(s) populated).`,
  );
} catch (error) {
  await connection.rollback().catch(() => undefined);
  throw error;
} finally {
  await connection.end();
}
