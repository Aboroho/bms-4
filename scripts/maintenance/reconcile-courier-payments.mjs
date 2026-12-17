#!/usr/bin/env node
import { Client } from 'pg';
import { loadEnv } from '../env.mjs';

loadEnv();

/**
 * Reconciles legacy courier-payment records against the current one-active-order
 * policy. This is an optional operational repair tool, not part of fresh setup.
 * It is safe to rerun after the current PostgreSQL schema has been migrated.
 */
const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL is required to reconcile courier payments.');
const protocol = new URL(connectionString).protocol;
if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
  throw new Error('Courier payment reconciliation requires a PostgreSQL DATABASE_URL.');
}

const client = new Client({ connectionString, connectionTimeoutMillis: 10_000, application_name: 'bms-courier-payment-reconcile' });
let transactionOpen = false;

async function requireSchema() {
  const tables = await client.query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
    [['CourierPayment', 'CourierPaymentUnmatched', 'OrderPaymentAssociation']],
  );
  const existingTables = new Set(tables.rows.map((row) => String(row.table_name)));
  const requiredTables = ['CourierPayment', 'CourierPaymentUnmatched', 'OrderPaymentAssociation'];
  if (!requiredTables.every((table) => existingTables.has(table))) {
    throw new Error('Courier payment tables are missing; run Prisma db:migrate before reconciling courier payments.');
  }

  const requiredColumnsByTable = {
    CourierPayment: ['amount', 'isVerified', 'apiTotalReceived', 'allocatedDeductions', 'unallocatedAmount'],
    CourierPaymentUnmatched: ['consignmentId', 'unmatchedReason'],
    OrderPaymentAssociation: [
      'orderId', 'activeOrderId', 'isActive', 'matchedBy', 'createdAt', 'replacedAt', 'replacedReason',
      'actorName', 'amount', 'allocatedDeduction', 'allocatedDelivery', 'allocatedCod', 'allocatedOther', 'allocatedReturn',
    ],
  };
  const columns = await client.query(
    `SELECT table_name, column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND (
       (table_name = 'CourierPayment' AND column_name = ANY($1::text[])) OR
       (table_name = 'CourierPaymentUnmatched' AND column_name = ANY($2::text[])) OR
       (table_name = 'OrderPaymentAssociation' AND column_name = ANY($3::text[]))
     )`,
    [
      requiredColumnsByTable.CourierPayment,
      requiredColumnsByTable.CourierPaymentUnmatched,
      requiredColumnsByTable.OrderPaymentAssociation,
    ],
  );
  const existingColumns = new Set(columns.rows.map((row) => `${row.table_name}.${row.column_name}`));
  const requiredColumns = Object.entries(requiredColumnsByTable).flatMap(([table, names]) => names.map((name) => `${table}.${name}`));
  if (!requiredColumns.every((column) => existingColumns.has(column))) {
    throw new Error('Courier reconciliation columns are missing; run Prisma db:migrate before reconciling courier payments.');
  }

  const indexes = await client.query(
    `SELECT 1
     FROM pg_index AS index_
     JOIN pg_class AS table_ ON table_.oid = index_.indrelid
     JOIN pg_namespace AS schema_ ON schema_.oid = table_.relnamespace
     JOIN pg_attribute AS column_ ON column_.attrelid = table_.oid AND column_.attname = 'activeOrderId'
       AND column_.attnum = ANY(index_.indkey)
     WHERE schema_.nspname = 'public' AND table_.relname = 'OrderPaymentAssociation'
       AND index_.indisunique AND index_.indisvalid AND index_.indnatts = 1
     LIMIT 1`,
  );
  if (indexes.rowCount === 0) {
    throw new Error('The active-association unique index is missing; run Prisma db:migrate before reconciling courier payments.');
  }
}

try {
  await client.connect();
  await requireSchema();
  await client.query('BEGIN');
  transactionOpen = true;

  const verifiedTotals = await client.query(
    `UPDATE "CourierPayment"
     SET "apiTotalReceived" = "amount"
     WHERE "isVerified" IS TRUE AND "apiTotalReceived" IS NULL`,
  );

  // Keep one active link per order, preferring a manual reconciliation and then
  // the newest row. The id tie-break makes the result deterministic.
  const duplicateAssociations = await client.query(
    `WITH ranked AS (
       SELECT "id", row_number() OVER (
         PARTITION BY "orderId"
         ORDER BY ("matchedBy" = 'MANUAL') DESC, "createdAt" DESC, "id" DESC
       ) AS rank
       FROM "OrderPaymentAssociation"
       WHERE "isActive" IS TRUE
     )
     UPDATE "OrderPaymentAssociation" AS older
     SET "isActive" = FALSE,
         "replacedAt" = COALESCE(older."replacedAt", CURRENT_TIMESTAMP(3)),
         "replacedReason" = COALESCE(
           older."replacedReason",
           'Duplicate active association deactivated during courier-payment reconciliation migration.'
         ),
         "actorName" = COALESCE(older."actorName", 'System')
     FROM ranked
     WHERE older."id" = ranked."id" AND ranked.rank > 1`,
  );

  const paymentTotals = await client.query(
    `WITH active AS (
       SELECT "courierPaymentId",
              SUM("amount") AS "matchedAmount",
              SUM(
                "allocatedDeduction"
                + COALESCE("allocatedDelivery", 0)
                + COALESCE("allocatedCod", 0)
                + COALESCE("allocatedOther", 0)
                + COALESCE("allocatedReturn", 0)
              ) AS "allocatedDeductions"
       FROM "OrderPaymentAssociation"
       WHERE "isActive" IS TRUE
       GROUP BY "courierPaymentId"
     ), totals AS (
       SELECT payment."id",
              GREATEST(ROUND(payment."amount" - COALESCE(active."matchedAmount", 0), 2), 0) AS "unallocatedAmount",
              COALESCE(active."allocatedDeductions", 0) AS "allocatedDeductions"
       FROM "CourierPayment" AS payment
       LEFT JOIN active ON active."courierPaymentId" = payment."id"
     )
     UPDATE "CourierPayment" AS payment
     SET "unallocatedAmount" = totals."unallocatedAmount",
         "allocatedDeductions" = totals."allocatedDeductions"
     FROM totals
     WHERE payment."id" = totals."id"`,
  );

  const associationKeys = await client.query(
    `UPDATE "OrderPaymentAssociation"
     SET "activeOrderId" = CASE WHEN "isActive" IS TRUE THEN "orderId" ELSE NULL END
     WHERE ("isActive" IS TRUE AND ("activeOrderId" IS NULL OR "activeOrderId" <> "orderId"))
        OR ("isActive" IS FALSE AND "activeOrderId" IS NOT NULL)`,
  );

  const duplicates = await client.query(
    `SELECT COUNT(*)::bigint AS total
     FROM (
       SELECT "orderId" FROM "OrderPaymentAssociation"
       WHERE "isActive" IS TRUE
       GROUP BY "orderId" HAVING COUNT(*) > 1
     ) AS active_duplicates`,
  );
  const invalidKeys = await client.query(
    `SELECT COUNT(*)::bigint AS total FROM "OrderPaymentAssociation"
     WHERE ("isActive" IS TRUE AND ("activeOrderId" IS NULL OR "activeOrderId" <> "orderId"))
        OR ("isActive" IS FALSE AND "activeOrderId" IS NOT NULL)`,
  );
  const duplicateCount = Number(duplicates.rows[0]?.total ?? 0);
  const invalidKeyCount = Number(invalidKeys.rows[0]?.total ?? 0);
  if (duplicateCount > 0 || invalidKeyCount > 0) {
    throw new Error(`${duplicateCount} duplicate active order(s) and ${invalidKeyCount} invalid active-order key(s) remain; transaction rolled back.`);
  }

  await client.query('COMMIT');
  transactionOpen = false;
  console.log(
    `Courier payment reconciliation is up to date (${verifiedTotals.rowCount ?? 0} received total(s) backfilled, ` +
      `${duplicateAssociations.rowCount ?? 0} duplicate association(s) deactivated, ` +
      `${paymentTotals.rowCount ?? 0} payment total(s) recalculated, ` +
      `${associationKeys.rowCount ?? 0} active-order key(s) populated).`,
  );
} catch (error) {
  if (transactionOpen) await client.query('ROLLBACK').catch(() => undefined);
  throw error;
} finally {
  await client.end();
}
