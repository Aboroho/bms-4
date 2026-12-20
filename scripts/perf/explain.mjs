#!/usr/bin/env node
/**
 * EXPLAIN (ANALYZE, BUFFERS) for the hot Stage-4 query shapes.
 *
 * Runs the same SQL the application issues (order list page, pre-order
 * availability classification, courier payment totals, customer revenue,
 * catalogue price sort, batched availability, sales report aggregate) against
 * the seeded performance database, and prints one plan per shape.
 *
 *   PERF_DATABASE_URL=postgresql://... node scripts/perf/explain.mjs
 *
 * Plans are read-only. The script never creates or drops indexes; Stage 5
 * index changes are separate forward-only migrations.
 */
import pg from 'pg';
import { assertDisposableDatabase } from './guard.mjs';

const { dbName, host } = assertDisposableDatabase(process.env.PERF_DATABASE_URL);
console.log(`Explaining against ${dbName} on ${host}\n`);
const client = new pg.Client({ connectionString: process.env.PERF_DATABASE_URL });
await client.connect();

const store = (await client.query('SELECT id FROM "Store" ORDER BY id LIMIT 1')).rows[0].id;
const day = (await client.query('SELECT max("orderDate") AS d FROM "Order"')).rows[0].d;

const scenarios = [
  {
    name: 'order list page (store scope, created desc, limit 25)',
    sql: `SELECT o."id", o."code", o."status", o."createdAt"
          FROM "Order" o
          WHERE o."storeId" = $1
          ORDER BY o."createdAt" DESC
          LIMIT 25`,
    params: [store],
  },
  {
    name: 'order list page (store + status set + created desc, limit 25)',
    sql: `SELECT o."id", o."code", o."status", o."createdAt"
          FROM "Order" o
          WHERE o."storeId" = $1 AND o."status" IN ('PENDING','CONFIRMED','READY_TO_DISPATCH','PACKAGED')
          ORDER BY o."createdAt" DESC
          LIMIT 25`,
    params: [store],
  },
  {
    name: 'pre-order availability classification (single grouped line pass)',
    sql: `WITH live AS (
            SELECT l."orderId" AS id,
                   bool_or(l."status" IN ('PRE_ORDER','PENDING','CONFIRMED','ON_HOLD')) AS "hasLiveLine",
                   bool_or(
                     COALESCE((
                       SELECT b."quantity" FROM "InventoryBalance" b
                       WHERE b."stockItemId" = l."stockItemId" AND b."storeId" = o."storeId" AND b."bucket" = 'AVAILABLE'
                     ), 0)
                     + CASE WHEN l."status" IN ('PENDING','CONFIRMED') THEN l."quantity" ELSE 0 END
                     < l."quantity"
                   ) AS "isShort"
            FROM "OrderLine" l
            JOIN "Order" o ON o."id" = l."orderId" AND o."status" = 'PRE_ORDER'
            WHERE l."status" <> 'CANCELLED'
            GROUP BY l."orderId"
          )
          SELECT live."id" FROM live WHERE live."hasLiveLine" AND live."isShort" IS TRUE`,
    params: [],
  },
  {
    name: 'courier payment totals (lateral matched total per payment)',
    sql: `WITH filtered AS MATERIALIZED (
            SELECT cp."id", COALESCE(cp."apiTotalReceived", cp."amount") AS received, cp."returnCharge"
            FROM "CourierPayment" cp
            WHERE cp."status" = 'PAID'
          )
          SELECT COALESCE(SUM(f.received), 0) AS amount,
                 COALESCE(SUM(GREATEST(f.received - COALESCE(m.total, 0), 0)), 0) AS unallocated,
                 COALESCE(SUM(COALESCE(f."returnCharge", 0)), 0) AS "returnCharge"
          FROM filtered f
          LEFT JOIN LATERAL (
            SELECT SUM(a."amount") AS total FROM "OrderPaymentAssociation" a
            WHERE a."courierPaymentId" = f."id" AND a."isActive" = true AND a."isIncluded" = true
          ) m ON TRUE`,
    params: [],
  },
  {
    name: 'customer revenue aggregate (GROUP BY customerId)',
    sql: `SELECT o."customerId", SUM(oc."amount") AS total
          FROM "OrderCollectable" oc
          JOIN "Order" o ON o."id" = oc."orderId"
          WHERE o."customerId" = ANY($1::text[])
            AND o."status" NOT IN ('CANCELLED','RETURNED')
          GROUP BY o."customerId"`,
    params: [(await client.query('SELECT id FROM "Customer" LIMIT 200')).rows.map((r) => r.id)],
  },
  {
    name: 'catalogue price sort page (MIN price, EXISTS stock, order + limit)',
    sql: `SELECT p."id"
          FROM "Product" p
          WHERE p."status" = 'ACTIVE'
            AND EXISTS (SELECT 1 FROM "StockItem" si WHERE si."productId" = p."id" AND si."isActive" = true)
            AND EXISTS (
              SELECT 1 FROM "StockItem" si
              JOIN "InventoryBalance" b ON b."stockItemId" = si."id"
              WHERE si."productId" = p."id" AND si."isActive" = true
                AND b."storeId" = $1 AND b."bucket" = 'AVAILABLE' AND b."quantity" > 0
            )
          ORDER BY (SELECT MIN(COALESCE(si."discountPrice", si."sellingPrice"))
                    FROM "StockItem" si WHERE si."productId" = p."id" AND si."isActive" = true) ASC,
                   p."title" ASC, p."id" ASC
          LIMIT 24 OFFSET 0`,
    params: [store],
  },
  {
    name: 'batched availability read (one query, 50 variants x 2 stores)',
    sql: `SELECT "stockItemId", "storeId", "bucket", "quantity"
          FROM "InventoryBalance"
          WHERE "stockItemId" = ANY($1::text[])
            AND "storeId" = ANY($2::text[])
            AND "bucket" IN ('AVAILABLE','BOOKED','DAMAGED','INCOMING_TRANSIT','OUTGOING_TRANSIT','COMPLETE','LOST')`,
    params: [
      (await client.query('SELECT id FROM "StockItem" LIMIT 50')).rows.map((r) => r.id),
      (await client.query('SELECT id FROM "Store"')).rows.map((r) => r.id),
    ],
  },
  {
    name: 'sales report aggregate (date bucket, delivered/exchanged realised)',
    sql: `SELECT to_char(o."orderDate" AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD') AS period,
                 COUNT(DISTINCT o."id") AS orders,
                 COALESCE(SUM(l."quantity"), 0) AS units,
                 COALESCE(SUM(l."lineTotal" + l."lineDiscount"), 0) AS gross,
                 COALESCE(SUM(l."lineDiscount"), 0) AS discounts,
                 COALESCE(SUM(CASE WHEN l."status" IN ('DELIVERED','EXCHANGED') AND l."quantity" > 0 THEN l."lineTotal" ELSE 0 END), 0) AS net
          FROM "OrderLine" l
          JOIN "Order" o ON o."id" = l."orderId"
          WHERE o."orderDate" >= $1::timestamptz - interval '90 days'
            AND o."orderDate" <= $1::timestamptz
            AND o."status" <> 'CANCELLED'
          GROUP BY 1
          ORDER BY 1`,
    params: [day],
  },
];

for (const scenario of scenarios) {
  console.log(`\n=== ${scenario.name} ===`);
  const result = await client.query(`EXPLAIN (ANALYZE, BUFFERS) ${scenario.sql}`, scenario.params);
  for (const row of result.rows) console.log(row['QUERY PLAN']);
}

console.log('\n=== indexes on the hot tables ===');
const indexes = await client.query(`
  SELECT tablename, indexname, indexdef FROM pg_indexes
  WHERE schemaname = 'public'
    AND tablename IN ('Order','OrderLine','OrderCollectable','CourierPayment','OrderPaymentAssociation','InventoryBalance','Product','StockItem')
  ORDER BY tablename, indexname`);
for (const row of indexes.rows) console.log(`${row.tablename}: ${row.indexname} -> ${row.indexdef}`);

await client.end();
