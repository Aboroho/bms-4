import 'dotenv/config';
import mariadb from 'mariadb';

/**
 * Add the nullable audit/allocation fields and the additive movement enum value
 * required by Return & Delivery quantity allocations. Existing receipts and
 * status-history rows remain untouched; null allocation references deliberately
 * identify legacy records.
 */
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required to add Return & Delivery allocation fields.');

const url = new URL(databaseUrl);
const connection = await mariadb.createConnection({
  host: url.hostname,
  port: Number(url.port || 3306),
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  database: decodeURIComponent(url.pathname.replace(/^\//, '')),
  connectTimeout: 10_000,
});

const quoteIdentifier = (identifier) => `\`${identifier.replaceAll('`', '``')}\``;
const quoteString = (value) => `'${String(value).replaceAll('\\', '\\\\').replaceAll("'", "''")}'`;

async function tableExists(tableName) {
  const rows = await connection.query(
    `SELECT TABLE_NAME FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [tableName],
  );
  return rows.length > 0;
}

async function columnInfo(tableName, columnName) {
  const rows = await connection.query(
    `SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT,
            CHARACTER_SET_NAME, COLLATION_NAME, COLUMN_COMMENT
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [tableName, columnName],
  );
  return rows[0] ?? null;
}

function parseEnumValues(columnType) {
  const match = /^enum\((.*)\)$/i.exec(columnType);
  if (!match) throw new Error(`Expected an ENUM column, received ${columnType}.`);

  const body = match[1];
  const values = [];
  let index = 0;
  while (index < body.length) {
    while (/\s|,/.test(body[index] ?? '')) index += 1;
    if (index >= body.length) break;
    if (body[index] !== "'") throw new Error(`Could not safely parse ENUM values: ${columnType}.`);
    index += 1;

    let value = '';
    let closed = false;
    while (index < body.length) {
      const character = body[index];
      if (character === '\\') {
        const next = body[index + 1];
        if (next === undefined) throw new Error(`Could not safely parse ENUM values: ${columnType}.`);
        const escapedCharacters = { '0': '\0', b: '\b', n: '\n', r: '\r', t: '\t', Z: '\u001a' };
        value += escapedCharacters[next] ?? next;
        index += 2;
      } else if (character === "'") {
        if (body[index + 1] === "'") {
          value += "'";
          index += 2;
        } else {
          index += 1;
          closed = true;
          break;
        }
      } else {
        value += character;
        index += 1;
      }
    }
    if (!closed) throw new Error(`Could not safely parse ENUM values: ${columnType}.`);
    values.push(value);
    while (/\s/.test(body[index] ?? '')) index += 1;
    if (index < body.length) {
      if (body[index] !== ',') throw new Error(`Could not safely parse ENUM values: ${columnType}.`);
      index += 1;
    }
  }
  return values;
}

async function ensureDeliveryReversalMovementType() {
  const tableName = 'InventoryMovement';
  if (!(await tableExists(tableName))) {
    console.log(`${tableName} does not exist yet; Prisma will create it with the current schema.`);
    return;
  }

  const column = await columnInfo(tableName, 'movementType');
  if (!column) throw new Error(`${tableName}.movementType is missing from the existing database.`);
  const values = parseEnumValues(column.COLUMN_TYPE);
  if (values.includes('DELIVERY_REVERSAL')) {
    console.log('InventoryMovement.movementType already includes DELIVERY_REVERSAL.');
    return;
  }

  const enumType = `ENUM(${[...values, 'DELIVERY_REVERSAL'].map(quoteString).join(', ')})`;
  const charset = column.CHARACTER_SET_NAME ? ` CHARACTER SET ${column.CHARACTER_SET_NAME}` : '';
  const collation = column.COLLATION_NAME ? ` COLLATE ${column.COLLATION_NAME}` : '';
  const nullable = column.IS_NULLABLE === 'YES' ? 'NULL' : 'NOT NULL';
  const defaultValue = column.COLUMN_DEFAULT === null ? '' : ` DEFAULT ${quoteString(column.COLUMN_DEFAULT)}`;
  const comment = column.COLUMN_COMMENT ? ` COMMENT ${quoteString(column.COLUMN_COMMENT)}` : '';

  await connection.query(
    `ALTER TABLE ${quoteIdentifier(tableName)}
     MODIFY COLUMN ${quoteIdentifier('movementType')} ${enumType}${charset}${collation} ${nullable}${defaultValue}${comment}`,
  );
  console.log('Added DELIVERY_REVERSAL to InventoryMovement.movementType without changing existing values.');
}

async function ensureNullableColumn(tableName, columnName, sqlType) {
  if (!(await tableExists(tableName))) {
    console.log(`${tableName} does not exist yet; Prisma will create it with the current schema.`);
    return false;
  }

  if (await columnInfo(tableName, columnName)) {
    console.log(`${tableName}.${columnName} already exists.`);
    return true;
  }

  await connection.query(
    `ALTER TABLE ${quoteIdentifier(tableName)} ADD COLUMN ${quoteIdentifier(columnName)} ${sqlType} NULL`,
  );
  console.log(`Added nullable ${tableName}.${columnName}; existing rows are unchanged.`);
  return true;
}

async function ensureAllocationLineReference(tableName) {
  const columnName = 'allocationLineId';
  if (!(await ensureNullableColumn(tableName, columnName, 'VARCHAR(191)'))) return;
  if (!(await tableExists('OrderLine'))) {
    throw new Error(`${tableName}.${columnName} exists but OrderLine does not; cannot add the allocation reference safely.`);
  }

  const references = await connection.query(
    `SELECT CONSTRAINT_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
     FROM information_schema.KEY_COLUMN_USAGE
     WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?
       AND REFERENCED_TABLE_NAME IS NOT NULL`,
    [tableName, columnName],
  );
  const correctReference = references.some(
    (reference) => reference.REFERENCED_TABLE_NAME === 'OrderLine' && reference.REFERENCED_COLUMN_NAME === 'id',
  );
  if (correctReference) {
    console.log(`${tableName}.${columnName} already references OrderLine.id.`);
    return;
  }
  if (references.length > 0) {
    throw new Error(`${tableName}.${columnName} already has an unexpected foreign-key reference.`);
  }

  const constraintName = `fk_${tableName}_allocationLine`;
  await connection.query(
    `ALTER TABLE ${quoteIdentifier(tableName)}
     ADD CONSTRAINT ${quoteIdentifier(constraintName)}
     FOREIGN KEY (${quoteIdentifier(columnName)}) REFERENCES ${quoteIdentifier('OrderLine')} (${quoteIdentifier('id')})
     ON DELETE SET NULL ON UPDATE CASCADE`,
  );
  console.log(`Added ${tableName}.${columnName} → OrderLine.id; legacy receipts remain unallocated.`);
}

try {
  await ensureDeliveryReversalMovementType();
  await ensureNullableColumn('OrderStatusHistory', 'note', 'VARCHAR(500)');
  await ensureAllocationLineReference('ReturnReceipt');
  await ensureAllocationLineReference('ExchangeGoodsReceipt');
} finally {
  await connection.end();
}
