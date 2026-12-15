import 'dotenv/config';
import mariadb from 'mariadb';

/**
 * Enforces policy §2.2 after Prisma has created the typed line columns. Every
 * purchase movement references its purchase line; receipt-triggered movements
 * also reference the exact receipt line. This safely backfills that secondary
 * FK for older receipt movements using the existing receipt-line relationship.
 */
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required to add the movement line check constraint.');

const url = new URL(databaseUrl);
const connection = await mariadb.createConnection({
  host: url.hostname,
  port: Number(url.port || 3306),
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  database: decodeURIComponent(url.pathname.replace(/^\/+/, '')),
  connectTimeout: 10_000,
});

const typedLineCheck = `(
  (referenceType = 'ORDER' AND orderLineId IS NOT NULL AND purchaseLineId IS NULL AND receiptLineId IS NULL AND adjustmentLineId IS NULL AND transferLineId IS NULL)
  OR (referenceType = 'PURCHASE' AND orderLineId IS NULL AND purchaseLineId IS NOT NULL AND adjustmentLineId IS NULL AND transferLineId IS NULL)
  OR (referenceType = 'ADJUSTMENT' AND orderLineId IS NULL AND purchaseLineId IS NULL AND receiptLineId IS NULL AND adjustmentLineId IS NOT NULL AND transferLineId IS NULL)
  OR (referenceType = 'TRANSFER' AND orderLineId IS NULL AND purchaseLineId IS NULL AND receiptLineId IS NULL AND adjustmentLineId IS NULL AND transferLineId IS NOT NULL)
)`;

// Keep a weaker shape check in place while legacy receipt movements are being
// backfilled. If the final strict check cannot be installed, this constraint
// still prevents unrelated or untyped movement rows from being added.
const transitionLineCheck = `(
  (referenceType = 'ORDER' AND orderLineId IS NOT NULL AND purchaseLineId IS NULL AND receiptLineId IS NULL AND adjustmentLineId IS NULL AND transferLineId IS NULL)
  OR (referenceType = 'PURCHASE' AND orderLineId IS NULL AND (purchaseLineId IS NOT NULL OR receiptLineId IS NOT NULL) AND adjustmentLineId IS NULL AND transferLineId IS NULL)
  OR (referenceType = 'ADJUSTMENT' AND orderLineId IS NULL AND purchaseLineId IS NULL AND receiptLineId IS NULL AND adjustmentLineId IS NOT NULL AND transferLineId IS NULL)
  OR (referenceType = 'TRANSFER' AND orderLineId IS NULL AND purchaseLineId IS NULL AND receiptLineId IS NULL AND adjustmentLineId IS NULL AND transferLineId IS NOT NULL)
)`;

// Validate the projected post-backfill shape before changing any constraint or
// row. In particular, do not silently keep a receipt movement whose two typed
// references disagree about which purchase line it belongs to.
const projectedLineCheck = `(
  (movement.referenceType = 'ORDER' AND movement.orderLineId IS NOT NULL AND movement.purchaseLineId IS NULL AND movement.receiptLineId IS NULL AND movement.adjustmentLineId IS NULL AND movement.transferLineId IS NULL)
  OR (
    movement.referenceType = 'PURCHASE'
    AND movement.orderLineId IS NULL
    AND movement.adjustmentLineId IS NULL
    AND movement.transferLineId IS NULL
    AND (
      (movement.receiptLineId IS NULL AND movement.purchaseLineId IS NOT NULL)
      OR (
        movement.receiptLineId IS NOT NULL
        AND receiptLine.id IS NOT NULL
        AND receiptLine.purchaseLineId IS NOT NULL
        AND (movement.purchaseLineId IS NULL OR movement.purchaseLineId = receiptLine.purchaseLineId)
      )
    )
  )
  OR (movement.referenceType = 'ADJUSTMENT' AND movement.orderLineId IS NULL AND movement.purchaseLineId IS NULL AND movement.receiptLineId IS NULL AND movement.adjustmentLineId IS NOT NULL AND movement.transferLineId IS NULL)
  OR (movement.referenceType = 'TRANSFER' AND movement.orderLineId IS NULL AND movement.purchaseLineId IS NULL AND movement.receiptLineId IS NULL AND movement.adjustmentLineId IS NULL AND movement.transferLineId IS NOT NULL)
)`;

const transitionConstraint = 'InventoryMovement_purchase_line_ref_transition';
const managedConstraints = [
  'InventoryMovement_one_line_ref',
  'InventoryMovement_exact_typed_line_ref',
  transitionConstraint,
];

try {
  const columns = await connection.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'InventoryMovement'
       AND COLUMN_NAME IN ('orderLineId', 'purchaseLineId', 'receiptLineId', 'adjustmentLineId', 'transferLineId')`,
  );
  const columnNames = new Set(columns.map((row) => String(row.COLUMN_NAME)));
  if (!['orderLineId', 'purchaseLineId', 'receiptLineId', 'adjustmentLineId', 'transferLineId'].every((name) => columnNames.has(name))) {
    console.log('InventoryMovement does not have the typed line columns yet; run Prisma db push before adding the constraint.');
  } else {
    const preflightRows = await connection.query(
      `SELECT COUNT(*) AS total
       FROM InventoryMovement AS movement
       LEFT JOIN PurchaseReceiptLine AS receiptLine ON receiptLine.id = movement.receiptLineId
       WHERE NOT ${projectedLineCheck}`,
    );
    const preflightInvalidRows = Number(preflightRows[0]?.total ?? 0);
    if (preflightInvalidRows > 0) {
      throw new Error(
        `${preflightInvalidRows} InventoryMovement row(s) cannot be safely backfilled to the typed line-reference rule. No rows or constraints were changed; inspect the affected references first.`,
      );
    }

    const constraints = await connection.query(
      `SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'InventoryMovement'
         AND CONSTRAINT_TYPE = 'CHECK'
         AND CONSTRAINT_NAME IN (?, ?, ?)`,
      managedConstraints,
    );
    const names = new Set(constraints.map((row) => String(row.CONSTRAINT_NAME)));
    const ddlParts = managedConstraints
      .filter((name) => names.has(name))
      .map((name) => `DROP CONSTRAINT \`${name}\``);
    ddlParts.push(`ADD CONSTRAINT \`${transitionConstraint}\` CHECK ${transitionLineCheck}`);
    await connection.query(`ALTER TABLE InventoryMovement ${ddlParts.join(', ')}`);

    // ReceiptLine already has the authoritative PurchaseLine FK. Copy only this
    // missing typed reference; the movement's quantity and direction are untouched.
    await connection.query(
      `UPDATE InventoryMovement AS movement
       JOIN PurchaseReceiptLine AS receiptLine ON receiptLine.id = movement.receiptLineId
       SET movement.purchaseLineId = receiptLine.purchaseLineId
       WHERE movement.referenceType = 'PURCHASE'
         AND movement.purchaseLineId IS NULL
         AND movement.receiptLineId IS NOT NULL`,
    );

    const violations = await connection.query(
      `SELECT COUNT(*) AS total FROM InventoryMovement
       WHERE NOT ${typedLineCheck}`,
    );
    const mismatchRows = await connection.query(
      `SELECT COUNT(*) AS total
       FROM InventoryMovement AS movement
       LEFT JOIN PurchaseReceiptLine AS receiptLine ON receiptLine.id = movement.receiptLineId
       WHERE movement.referenceType = 'PURCHASE'
         AND movement.receiptLineId IS NOT NULL
         AND (receiptLine.id IS NULL OR movement.purchaseLineId IS NULL OR movement.purchaseLineId <> receiptLine.purchaseLineId)`,
    );
    const invalidRows = Number(violations[0]?.total ?? 0);
    const mismatchedRows = Number(mismatchRows[0]?.total ?? 0);
    if (invalidRows > 0 || mismatchedRows > 0) {
      throw new Error(
        `${invalidRows} movement row(s) fail the typed line check and ${mismatchedRows} receipt movement(s) have mismatched purchase-line references. The transitional constraint remains in place; inspect the affected rows before retrying.`,
      );
    }

    // Add the stricter rule before dropping the transition check. If this ALTER
    // fails, the transitional check remains as a safety net.
    await connection.query(
      `ALTER TABLE InventoryMovement
         ADD CONSTRAINT InventoryMovement_exact_typed_line_ref CHECK ${typedLineCheck}`,
    );
    await connection.query(`ALTER TABLE InventoryMovement DROP CONSTRAINT \`${transitionConstraint}\``);
    console.log('InventoryMovement_exact_typed_line_ref is up to date.');
  }
} finally {
  await connection.end();
}
