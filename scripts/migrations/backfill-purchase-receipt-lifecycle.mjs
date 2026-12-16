import 'dotenv/config';
import mariadb from 'mariadb';

/**
 * Reconciles active receipt-line quantities with the immutable receipt movements
 * after Prisma has added the lifecycle metadata. This is safe to rerun: it
 * derives the net from the ledger rather than subtracting corrections from the
 * current quantity. Cancellation reversals are excluded because cancellation
 * does not erase the historical receipt.
 */
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required to backfill purchase receipt lifecycle data.');

const url = new URL(databaseUrl);
const connection = await mariadb.createConnection({
  host: url.hostname,
  port: Number(url.port || 3306),
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  database: decodeURIComponent(url.pathname.replace(/^\/+/, '')),
  connectTimeout: 10_000,
});

const receiptMovementTotals = `
  SELECT
    receiptLineId,
    SUM(CASE
      WHEN reversesMovementId IS NULL
        AND ((sourceBucket = 'IN_AIR' AND destinationBucket = 'AVAILABLE')
          OR (sourceBucket = 'NULL' AND destinationBucket = 'AVAILABLE'))
      THEN quantity ELSE 0
    END) AS receivedQuantity,
    SUM(CASE
      WHEN reversesMovementId IS NOT NULL
        AND (reason IS NULL OR reason NOT LIKE 'Cancel purchase:%')
      THEN quantity ELSE 0
    END) AS correctedQuantity
  FROM InventoryMovement
  WHERE referenceType = 'PURCHASE' AND receiptLineId IS NOT NULL
  GROUP BY receiptLineId
`;

try {
  const tables = await connection.query(
    `SELECT TABLE_NAME FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME IN ('PurchaseReceipt', 'PurchaseReceiptLine', 'InventoryMovement')`,
  );
  const existingTables = new Set(tables.map((row) => String(row.TABLE_NAME)));
  const requiredTables = ['PurchaseReceipt', 'PurchaseReceiptLine', 'InventoryMovement'];
  if (!requiredTables.every((table) => existingTables.has(table))) {
    throw new Error('Purchase receipt tables are missing; run Prisma db push before the receipt lifecycle backfill.');
  }

  const columns = await connection.query(
    `SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND ((TABLE_NAME = 'PurchaseReceipt' AND COLUMN_NAME = 'deletedAt')
         OR (TABLE_NAME = 'PurchaseReceiptLine' AND COLUMN_NAME IN ('deletedAt', 'deletedByName', 'deleteReason', 'updatedAt'))
         OR (TABLE_NAME = 'InventoryMovement' AND COLUMN_NAME IN ('receiptLineId', 'purchaseLineId')))`,
  );
  const columnSet = new Set(columns.map((row) => `${row.TABLE_NAME}.${row.COLUMN_NAME}`));
  const requiredColumns = [
    'PurchaseReceipt.deletedAt',
    'PurchaseReceiptLine.deletedAt',
    'PurchaseReceiptLine.deletedByName',
    'PurchaseReceiptLine.deleteReason',
    'PurchaseReceiptLine.updatedAt',
    'InventoryMovement.receiptLineId',
    'InventoryMovement.purchaseLineId',
  ];
  if (!requiredColumns.every((column) => columnSet.has(column))) {
    throw new Error('Receipt lifecycle columns are missing; run Prisma db push before the receipt lifecycle backfill.');
  }

  const mismatches = await connection.query(
    `SELECT COUNT(*) AS total
     FROM InventoryMovement AS movement
     LEFT JOIN PurchaseReceiptLine AS receiptLine ON receiptLine.id = movement.receiptLineId
     WHERE movement.referenceType = 'PURCHASE'
       AND movement.receiptLineId IS NOT NULL
       AND (receiptLine.id IS NULL OR movement.purchaseLineId IS NULL OR movement.purchaseLineId <> receiptLine.purchaseLineId)`,
  );
  const mismatchedRows = Number(mismatches[0]?.total ?? 0);
  if (mismatchedRows > 0) {
    throw new Error(`${mismatchedRows} receipt movement(s) point at a different purchase line than their receipt item.`);
  }

  const excessiveCorrections = await connection.query(
    `SELECT COUNT(*) AS total
     FROM PurchaseReceiptLine AS receiptLine
     JOIN PurchaseReceipt AS receipt ON receipt.id = receiptLine.receiptId
     JOIN (${receiptMovementTotals}) AS ledger ON ledger.receiptLineId = receiptLine.id
     WHERE receipt.deletedAt IS NULL
       AND receiptLine.deletedAt IS NULL
       AND ledger.correctedQuantity > ledger.receivedQuantity`,
  );
  const excessiveRows = Number(excessiveCorrections[0]?.total ?? 0);
  if (excessiveRows > 0) {
    throw new Error(`${excessiveRows} active receipt item(s) have more reversal quantity than original receipt movements; no rows were changed.`);
  }

  const belowLedger = await connection.query(
    `SELECT COUNT(*) AS total
     FROM PurchaseReceiptLine AS receiptLine
     JOIN PurchaseReceipt AS receipt ON receipt.id = receiptLine.receiptId
     JOIN (${receiptMovementTotals}) AS ledger ON ledger.receiptLineId = receiptLine.id
     WHERE receipt.deletedAt IS NULL
       AND receiptLine.deletedAt IS NULL
       AND ledger.receivedQuantity > 0
       AND receiptLine.quantity < GREATEST(ledger.receivedQuantity - ledger.correctedQuantity, 0)`,
  );
  const belowLedgerRows = Number(belowLedger[0]?.total ?? 0);
  if (belowLedgerRows > 0) {
    throw new Error(`${belowLedgerRows} active receipt item(s) have fewer saved units than the movement ledger; no rows were changed.`);
  }

  const result = await connection.query(
    `UPDATE PurchaseReceiptLine AS receiptLine
     JOIN PurchaseReceipt AS receipt ON receipt.id = receiptLine.receiptId
     JOIN (${receiptMovementTotals}) AS ledger ON ledger.receiptLineId = receiptLine.id
     SET
       receiptLine.lineTotal = ROUND(
         receiptLine.unitCost * GREATEST(ledger.receivedQuantity - ledger.correctedQuantity, 0),
         2
       ),
       receiptLine.deletedAt = CASE
         WHEN GREATEST(ledger.receivedQuantity - ledger.correctedQuantity, 0) = 0
           THEN COALESCE(receiptLine.deletedAt, CURRENT_TIMESTAMP(3))
         ELSE receiptLine.deletedAt
       END,
       receiptLine.deleteReason = CASE
         WHEN GREATEST(ledger.receivedQuantity - ledger.correctedQuantity, 0) = 0
           THEN COALESCE(receiptLine.deleteReason, 'Receipt quantity fully corrected before receipt lifecycle audit')
         ELSE receiptLine.deleteReason
       END,
       receiptLine.deletedByName = CASE
         WHEN GREATEST(ledger.receivedQuantity - ledger.correctedQuantity, 0) = 0
           THEN COALESCE(receiptLine.deletedByName, 'Historical correction')
         ELSE receiptLine.deletedByName
       END,
       receiptLine.quantity = GREATEST(ledger.receivedQuantity - ledger.correctedQuantity, 0),
       receiptLine.updatedAt = CURRENT_TIMESTAMP(3)
     WHERE receipt.deletedAt IS NULL
       AND receiptLine.deletedAt IS NULL
       AND ledger.receivedQuantity > 0
       AND (
         receiptLine.quantity <> GREATEST(ledger.receivedQuantity - ledger.correctedQuantity, 0)
         OR receiptLine.lineTotal <> ROUND(
           receiptLine.unitCost * GREATEST(ledger.receivedQuantity - ledger.correctedQuantity, 0),
           2
         )
         OR GREATEST(ledger.receivedQuantity - ledger.correctedQuantity, 0) = 0
       )`,
  );

  console.log(`Reconciled ${Number(result.affectedRows ?? 0)} active purchase receipt item(s) from ledger history.`);
} finally {
  await connection.end();
}
