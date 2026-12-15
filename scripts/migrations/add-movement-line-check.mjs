import 'dotenv/config';
import mariadb from 'mariadb';

/**
 * Enforces policy §2.2 after Prisma has created the typed line columns. Every
 * movement must have exactly one line FK, and that FK must match referenceType.
 * Purchase movements may identify either a purchase line or a specific receipt
 * line. This deliberately does not infer or backfill historical references.
 */
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required to add the movement line check constraint.');

const url = new URL(databaseUrl);
const connection = await mariadb.createConnection({
  host: url.hostname,
  port: Number(url.port || 3306),
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  database: decodeURIComponent(url.pathname.replace(/^\//, '')),
  connectTimeout: 10_000,
});

const typedLineCheck = `(
  (\`referenceType\` = 'ORDER' AND \`orderLineId\` IS NOT NULL AND \`purchaseLineId\` IS NULL AND \`receiptLineId\` IS NULL AND \`adjustmentLineId\` IS NULL AND \`transferLineId\` IS NULL)
  OR (\`referenceType\` = 'PURCHASE' AND \`orderLineId\` IS NULL AND \`purchaseLineId\` IS NOT NULL AND \`receiptLineId\` IS NULL AND \`adjustmentLineId\` IS NULL AND \`transferLineId\` IS NULL)
  OR (\`referenceType\` = 'PURCHASE' AND \`orderLineId\` IS NULL AND \`purchaseLineId\` IS NULL AND \`receiptLineId\` IS NOT NULL AND \`adjustmentLineId\` IS NULL AND \`transferLineId\` IS NULL)
  OR (\`referenceType\` = 'ADJUSTMENT' AND \`orderLineId\` IS NULL AND \`purchaseLineId\` IS NULL AND \`receiptLineId\` IS NULL AND \`adjustmentLineId\` IS NOT NULL AND \`transferLineId\` IS NULL)
  OR (\`referenceType\` = 'TRANSFER' AND \`orderLineId\` IS NULL AND \`purchaseLineId\` IS NULL AND \`receiptLineId\` IS NULL AND \`adjustmentLineId\` IS NULL AND \`transferLineId\` IS NOT NULL)
)`

try {
  const columns = await connection.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'InventoryMovement'
       AND COLUMN_NAME IN ('orderLineId', 'purchaseLineId', 'receiptLineId', 'adjustmentLineId', 'transferLineId')`,
  );
  if (columns.length < 5) {
    console.log('InventoryMovement does not have the typed line columns yet; run Prisma db push before adding the constraint.');
  } else {
    const violations = await connection.query(
      `SELECT COUNT(*) AS total FROM \`InventoryMovement\`
       WHERE NOT ${typedLineCheck}`,
    );
    const invalidRows = Number(violations[0]?.total ?? 0);
    if (invalidRows > 0) {
      throw new Error(
        `${invalidRows} existing InventoryMovement row(s) do not have exactly one matching typed line reference. No rows were backfilled; use a deliberate database reset before applying this policy.`,
      );
    }

    const constraints = await connection.query(
      `SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'InventoryMovement'
         AND CONSTRAINT_TYPE = 'CHECK'
         AND CONSTRAINT_NAME IN ('InventoryMovement_one_line_ref', 'InventoryMovement_exact_typed_line_ref')`,
    );
    const names = new Set(constraints.map((row) => String(row.CONSTRAINT_NAME)));
    if (names.has('InventoryMovement_exact_typed_line_ref')) {
      await connection.query('ALTER TABLE `InventoryMovement` DROP CONSTRAINT `InventoryMovement_exact_typed_line_ref`');
    }
    if (names.has('InventoryMovement_one_line_ref')) {
      await connection.query('ALTER TABLE `InventoryMovement` DROP CONSTRAINT `InventoryMovement_one_line_ref`');
    }
    await connection.query(
      `ALTER TABLE \`InventoryMovement\`
         ADD CONSTRAINT \`InventoryMovement_exact_typed_line_ref\` CHECK ${typedLineCheck}`,
    );
    console.log('InventoryMovement_exact_typed_line_ref is up to date.');
  }
} finally {
  await connection.end();
}
