import 'dotenv/config';
import mariadb from 'mariadb';

/**
 * Policy §2.2: a movement points at exactly one document line, through the typed
 * `orderLineId` / `purchaseLineId` / `adjustmentLineId` / `transferLineId`
 * columns. Prisma cannot express a CHECK constraint, so it is added here.
 *
 * The constraint allows a movement with no line at all (opening stock and other
 * document-level movements do not belong to a line) but never two at once.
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

try {
  const columns = await connection.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'InventoryMovement'
       AND COLUMN_NAME IN ('orderLineId', 'purchaseLineId', 'adjustmentLineId', 'transferLineId')`,
  );
  if (columns.length < 4) {
    console.log('InventoryMovement does not have the typed line columns yet; the constraint is skipped.');
    process.exit(0);
  }
  const existing = await connection.query(
    `SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'InventoryMovement'
       AND CONSTRAINT_TYPE = 'CHECK' AND CONSTRAINT_NAME = 'InventoryMovement_one_line_ref'`,
  );
  if (existing.length > 0) {
    console.log('InventoryMovement_one_line_ref already exists.');
    process.exit(0);
  }
  /*
   * MariaDB enforces CHECK constraints from 10.2.1 onwards. A violation is a
   * data problem (a movement claiming two lines), never something to hide, so
   * the failure is reported and re-thrown.
   */
  await connection.query(
    `ALTER TABLE \`InventoryMovement\`
       ADD CONSTRAINT \`InventoryMovement_one_line_ref\` CHECK (
         (\`orderLineId\` IS NOT NULL) + (\`purchaseLineId\` IS NOT NULL)
         + (\`adjustmentLineId\` IS NOT NULL) + (\`transferLineId\` IS NOT NULL) <= 1
       )`,
  );
  console.log('InventoryMovement_one_line_ref added.');
} finally {
  await connection.end();
}
