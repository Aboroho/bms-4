#!/usr/bin/env node
import { config } from 'dotenv';
import mariadb from 'mariadb';

// Local project settings win over .env; explicit process variables win over both.
config({ path: '.env.local' });
config({ path: '.env' });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required to verify the inventory ledger constraint.');

const url = new URL(databaseUrl);
const database = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
if (!database) throw new Error('DATABASE_URL must include a database name.');

const connection = await mariadb.createConnection({
  host: url.hostname,
  port: Number(url.port || 3306),
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  database,
  connectTimeout: 10_000,
});

const constraintName = 'InventoryMovement_exact_typed_line_ref';
const shape = `(
  (referenceType = 'ORDER' AND orderLineId IS NOT NULL AND purchaseLineId IS NULL AND receiptLineId IS NULL AND adjustmentLineId IS NULL AND transferLineId IS NULL)
  OR (referenceType = 'PURCHASE' AND orderLineId IS NULL AND purchaseLineId IS NOT NULL AND adjustmentLineId IS NULL AND transferLineId IS NULL)
  OR (referenceType = 'ADJUSTMENT' AND orderLineId IS NULL AND purchaseLineId IS NULL AND receiptLineId IS NULL AND adjustmentLineId IS NOT NULL AND transferLineId IS NULL)
  OR (referenceType = 'TRANSFER' AND orderLineId IS NULL AND purchaseLineId IS NULL AND receiptLineId IS NULL AND adjustmentLineId IS NULL AND transferLineId IS NOT NULL)
)`;

function parseCheckClause(expression) {
  const tokens = [];
  const pattern = /\s+|`(?:``|[^`])*`|'(?:''|\\.|[^'])*'|[A-Za-z_][A-Za-z0-9_$]*|[()=]/gy;
  let offset = 0;
  while (offset < expression.length) {
    pattern.lastIndex = offset;
    const match = pattern.exec(expression);
    if (!match) throw new Error(`Unsupported token in inventory CHECK definition near: ${expression.slice(offset, offset + 40)}`);
    offset = pattern.lastIndex;
    if (!/^\s+$/.test(match[0])) tokens.push(match[0]);
  }

  let index = 0;
  const peek = () => tokens[index]?.toLowerCase();
  const take = () => tokens[index++];
  const expect = (token) => {
    if (peek() !== token) throw new Error(`Expected ${token} in inventory CHECK definition.`);
    return take();
  };
  const combine = (operator, terms) => {
    const flat = terms.flatMap((term) => Array.isArray(term) && term[0] === operator ? term.slice(1) : [term]);
    return flat.length === 1 ? flat[0] : [operator, ...flat];
  };
  const parsePrimary = () => {
    if (peek() === '(') {
      take();
      const nested = parseOr();
      expect(')');
      return nested;
    }
    const columnToken = take();
    if (!columnToken || !/^(?:`(?:``|[^`])+`|[A-Za-z_][A-Za-z0-9_$]*)$/.test(columnToken)) {
      throw new Error('Expected a column name in inventory CHECK definition.');
    }
    const column = columnToken.replace(/^`|`$/g, '').replace(/``/g, '`').toLowerCase();
    if (peek() === '=') {
      take();
      const value = take();
      if (!value || !/^'(?:''|\\.|[^'])*'$/.test(value)) throw new Error('Expected a string literal in inventory CHECK definition.');
      return ['=', column, value.slice(1, -1).replace(/''/g, "'").replace(/\\\\/g, '\\')];
    }
    expect('is');
    const not = peek() === 'not' ? (take(), true) : false;
    expect('null');
    return [not ? 'is not null' : 'is null', column];
  };
  const parseAnd = () => {
    const terms = [parsePrimary()];
    while (peek() === 'and') {
      take();
      terms.push(parsePrimary());
    }
    return combine('and', terms);
  };
  const parseOr = () => {
    const terms = [parseAnd()];
    while (peek() === 'or') {
      take();
      terms.push(parseAnd());
    }
    return combine('or', terms);
  };

  const parsed = parseOr();
  if (index !== tokens.length) throw new Error('Unexpected trailing tokens in inventory CHECK definition.');
  return parsed;
}

try {
  const columns = await connection.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'InventoryMovement'
       AND COLUMN_NAME IN ('referenceType', 'orderLineId', 'purchaseLineId', 'receiptLineId', 'adjustmentLineId', 'transferLineId')`,
  );
  const names = new Set(columns.map((row) => String(row.COLUMN_NAME)));
  const required = ['referenceType', 'orderLineId', 'purchaseLineId', 'receiptLineId', 'adjustmentLineId', 'transferLineId'];
  if (!required.every((name) => names.has(name))) {
    throw new Error('The current InventoryMovement schema is missing typed reference columns; run db push first.');
  }

  const invalid = await connection.query(`SELECT COUNT(*) AS total FROM InventoryMovement WHERE NOT ${shape}`);
  const invalidCount = Number(invalid[0]?.total ?? 0);
  if (invalidCount > 0) {
    throw new Error(`${invalidCount} InventoryMovement row(s) violate the current typed-line policy; no constraint was changed.`);
  }

  const existing = await connection.query(
    `SELECT checks.CHECK_CLAUSE FROM information_schema.TABLE_CONSTRAINTS AS constraints_
     JOIN information_schema.CHECK_CONSTRAINTS AS checks
       ON checks.CONSTRAINT_SCHEMA = constraints_.CONSTRAINT_SCHEMA
      AND checks.CONSTRAINT_NAME = constraints_.CONSTRAINT_NAME
     WHERE constraints_.TABLE_SCHEMA = DATABASE() AND constraints_.TABLE_NAME = 'InventoryMovement'
       AND constraints_.CONSTRAINT_TYPE = 'CHECK' AND constraints_.CONSTRAINT_NAME = ?`,
    [constraintName],
  );
  if (existing.length === 0) {
    await connection.query(
      `ALTER TABLE InventoryMovement ADD CONSTRAINT \`${constraintName}\` CHECK ${shape}`,
    );
  } else if (existing.length !== 1 || JSON.stringify(parseCheckClause(existing[0].CHECK_CLAUSE)) !== JSON.stringify(parseCheckClause(shape))) {
    throw new Error(`${constraintName} exists with a different definition; refusing to treat the inventory policy constraint as verified.`);
  }
  console.log(`${constraintName} verified for database ${database}.`);
} finally {
  await connection.end();
}
