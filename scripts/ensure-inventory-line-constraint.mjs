#!/usr/bin/env node
import { Client } from 'pg';
import { loadEnv } from './env.mjs';

loadEnv();
const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL is required to verify the inventory ledger constraint.');
const protocol = new URL(connectionString).protocol;
if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
  throw new Error('Inventory constraint verification requires a PostgreSQL DATABASE_URL.');
}

const constraintName = 'InventoryMovement_exact_typed_line_ref';
const shape = `(
  ("referenceType" = 'ORDER' AND "orderLineId" IS NOT NULL AND "purchaseLineId" IS NULL AND "receiptLineId" IS NULL AND "adjustmentLineId" IS NULL AND "transferLineId" IS NULL)
  OR ("referenceType" = 'PURCHASE' AND "orderLineId" IS NULL AND "purchaseLineId" IS NOT NULL AND "adjustmentLineId" IS NULL AND "transferLineId" IS NULL)
  OR ("referenceType" = 'ADJUSTMENT' AND "orderLineId" IS NULL AND "purchaseLineId" IS NULL AND "receiptLineId" IS NULL AND "adjustmentLineId" IS NOT NULL AND "transferLineId" IS NULL)
  OR ("referenceType" = 'TRANSFER' AND "orderLineId" IS NULL AND "purchaseLineId" IS NULL AND "receiptLineId" IS NULL AND "adjustmentLineId" IS NULL AND "transferLineId" IS NOT NULL)
)`;

function parseCheckClause(expression) {
  const source = expression.replace(/^\s*CHECK\s*/i, '');
  const tokens = [];
  const pattern = /\s+|"(?:""|[^"])*"|'(?:''|\\.|[^'])*'|::|[A-Za-z_][A-Za-z0-9_$]*|[().=]/gy;
  let offset = 0;
  while (offset < source.length) {
    pattern.lastIndex = offset;
    const match = pattern.exec(source);
    if (!match) throw new Error(`Unsupported token in inventory CHECK definition near: ${source.slice(offset, offset + 40)}`);
    offset = pattern.lastIndex;
    if (!/^\s+$/.test(match[0])) tokens.push(match[0]);
  }

  // PostgreSQL's pg_get_constraintdef adds casts and redundant parentheses
  // around varchar operands. They do not change this CHECK's comparison policy.
  const normalizedTokens = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i] !== '::') {
      normalizedTokens.push(tokens[i]);
      continue;
    }
    i += 1;
    if (!tokens[i] || !/^(?:"(?:""|[^"])+"|[A-Za-z_][A-Za-z0-9_$]*)$/.test(tokens[i])) {
      throw new Error('Expected a type name in inventory CHECK cast.');
    }
    while (tokens[i + 1] === '.') {
      i += 2;
      if (!tokens[i] || !/^(?:"(?:""|[^"])+"|[A-Za-z_][A-Za-z0-9_$]*)$/.test(tokens[i])) {
        throw new Error('Expected a qualified type name in inventory CHECK cast.');
      }
    }
  }
  let removedParentheses = true;
  while (removedParentheses) {
    removedParentheses = false;
    for (let i = 0; i < normalizedTokens.length - 2; i += 1) {
      const operand = normalizedTokens[i + 1];
      if (
        normalizedTokens[i] === '(' && normalizedTokens[i + 2] === ')' &&
        /^(?:"(?:""|[^"])+"|[A-Za-z_][A-Za-z0-9_$]*|'(?:''|\\.|[^'])*')$/.test(operand)
      ) {
        normalizedTokens.splice(i, 3, operand);
        removedParentheses = true;
        break;
      }
    }
  }

  let index = 0;
  const peek = () => normalizedTokens[index]?.toLowerCase();
  const take = () => normalizedTokens[index++];
  const expect = (token) => {
    if (peek() !== token) throw new Error(`Expected ${token} in inventory CHECK definition.`);
    return take();
  };
  const combine = (operator, terms) => {
    const flat = terms.flatMap((term) => Array.isArray(term) && term[0] === operator ? term.slice(1) : [term]);
    return flat.length === 1 ? flat[0] : [operator, ...flat];
  };
  const parseName = () => {
    const token = take();
    if (!token || !/^(?:"(?:""|[^"])+"|[A-Za-z_][A-Za-z0-9_$]*)$/.test(token)) {
      throw new Error('Expected a name in inventory CHECK definition.');
    }
    return token.startsWith('"') ? token.slice(1, -1).replace(/""/g, '"').toLowerCase() : token.toLowerCase();
  };
  const parsePrimary = () => {
    if (peek() === '(') {
      take();
      const nested = parseOr();
      expect(')');
      return nested;
    }

    const column = parseName();
    // PostgreSQL may render a varchar comparison as `column::text`.
    while (peek() === '::') {
      take();
      parseName();
      while (peek() === '.') {
        take();
        parseName();
      }
    }
    if (peek() === '=') {
      take();
      const value = take();
      if (!value || !/^'(?:''|\\.|[^'])*'$/.test(value)) {
        throw new Error('Expected a string literal in inventory CHECK definition.');
      }
      // pg_get_constraintdef may add a cast to the enum type for literals.
      while (peek() === '::') {
        take();
        parseName();
        while (peek() === '.') {
          take();
          parseName();
        }
      }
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
  if (index !== normalizedTokens.length) throw new Error('Unexpected trailing tokens in inventory CHECK definition.');
  return parsed;
}

const client = new Client({ connectionString, connectionTimeoutMillis: 10_000, application_name: 'bms-inventory-constraint' });
try {
  await client.connect();
  const columns = await client.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'InventoryMovement'
       AND column_name = ANY($1::text[])`,
    [['referenceType', 'orderLineId', 'purchaseLineId', 'receiptLineId', 'adjustmentLineId', 'transferLineId']],
  );
  const names = new Set(columns.rows.map((row) => String(row.column_name)));
  const required = ['referenceType', 'orderLineId', 'purchaseLineId', 'receiptLineId', 'adjustmentLineId', 'transferLineId'];
  if (!required.every((name) => names.has(name))) {
    throw new Error('The current InventoryMovement schema is missing typed reference columns; run db:migrate first.');
  }

  await client.query('BEGIN');
  const invalid = await client.query(`SELECT COUNT(*)::bigint AS total FROM "InventoryMovement" WHERE NOT ${shape}`);
  const invalidCount = Number(invalid.rows[0]?.total ?? 0);
  if (invalidCount > 0) {
    throw new Error(`${invalidCount} InventoryMovement row(s) violate the current typed-line policy; no constraint was changed.`);
  }

  const existing = await client.query(
    `SELECT pg_get_constraintdef(oid) AS definition
     FROM pg_constraint
     WHERE conrelid = 'public."InventoryMovement"'::regclass
       AND conname = $1 AND contype = 'c'`,
    [constraintName],
  );
  if (existing.rowCount === 0) {
    await client.query(`ALTER TABLE "InventoryMovement" ADD CONSTRAINT "${constraintName}" CHECK ${shape}`);
  } else if (
    existing.rowCount !== 1 ||
    JSON.stringify(parseCheckClause(existing.rows[0].definition)) !== JSON.stringify(parseCheckClause(shape))
  ) {
    throw new Error(`${constraintName} exists with a different definition; refusing to treat the inventory policy constraint as verified.`);
  }
  await client.query('COMMIT');
  console.log(`${constraintName} verified for PostgreSQL database ${new URL(connectionString).pathname.slice(1)}.`);
} catch (error) {
  await client.query('ROLLBACK').catch(() => undefined);
  throw error;
} finally {
  await client.end();
}
