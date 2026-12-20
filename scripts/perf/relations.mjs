#!/usr/bin/env node
/**
 * Order page relation-loading comparison (Stage 5 follow-up).
 *
 * Compares three ways to load one page of the order list with its display
 * relations:
 *   1. current Prisma query strategy: one page query + one query per relation
 *      (sequential, as the client issues them on one connection);
 *   2. the same relation queries issued in parallel (best case for strategy 1);
 *   3. a single joined SQL statement with JSON aggregation.
 *
 * For each, it measures query count, wall time, rows/bytes returned and
 * PostgreSQL buffers (EXPLAIN for the joined statement). Page sizes 10/25/50.
 * Read-only; run against the disposable seed database.
 *
 *   PERF_DATABASE_URL=... node scripts/perf/relations.mjs
 */
import pg from 'pg';
import { assertDisposableDatabase } from './guard.mjs';

const { dbName, host } = assertDisposableDatabase(process.env.PERF_DATABASE_URL);
const client = new pg.Client({ connectionString: process.env.PERF_DATABASE_URL });
await client.connect();
console.log(`Relation comparison on ${dbName} (${host})`);

const storeId = (await client.query('SELECT id FROM "Store" ORDER BY code LIMIT 1')).rows[0].id;
const PAGE_SIZES = [10, 25, 50];
const REPEATS = 5;

const relations = [
  ['collectable', 'SELECT "orderId","amount" FROM "OrderCollectable" WHERE "orderId" = ANY($1::text[])'],
  ['collections', 'SELECT "orderId","amount","source" FROM "OrderCollection" WHERE "orderId" = ANY($1::text[])'],
  ['charges', 'SELECT "orderId","amount","chargeType","source" FROM "OrderCharge" WHERE "orderId" = ANY($1::text[])'],
  ['labels', 'SELECT "orderId","id","text","type","source" FROM "OrderLabel" WHERE "orderId" = ANY($1::text[])'],
  ['consignment', 'SELECT "orderId","consignmentId","trackingCode","provider" FROM "CourierConsignment" WHERE "orderId" = ANY($1::text[])'],
  ['refunds', 'SELECT "orderId","id" FROM "Refund" WHERE "orderId" = ANY($1::text[])'],
  ['store', 'SELECT "id","name" FROM "Store" WHERE "id" = ANY($1::text[])'],
  ['lines', 'SELECT "orderId","id","stockItemId","sku","quantity","status","lineTotal" FROM "OrderLine" WHERE "orderId" = ANY($1::text[])'],
  ['exchangeLinks', 'SELECT "originalOrderId","id","quantity","status" FROM "ExchangeLink" WHERE "originalOrderId" = ANY($1::text[])'],
  ['exchangeLinksAsNew', 'SELECT "exchangeOrderId","id","quantity","status" FROM "ExchangeLink" WHERE "exchangeOrderId" = ANY($1::text[])'],
  ['statusHistory', 'SELECT "orderId","id","fromStatus","toStatus","createdAt" FROM "OrderStatusHistory" WHERE "orderId" = ANY($1::text[])'],
  ['deliveries', 'SELECT "orderId","id","event","detail","createdAt" FROM "OrderDeliveryLog" WHERE "orderId" = ANY($1::text[])'],
];

const PAGE_QUERY = `SELECT "id","code","channel","status","courierStatus","settlementStatus","customerName","customerPhone","orderDate","createdAt","deliveryDistrict"
  FROM "Order" WHERE "storeId" = $1 ORDER BY "createdAt" DESC, id DESC LIMIT $2`;

const JOINED_QUERY = `
  SELECT o."id", o."code", o."status", o."createdAt",
    (SELECT json_agg(json_build_object('amount', c."amount")) FROM "OrderCollectable" c WHERE c."orderId" = o."id") AS collectable,
    (SELECT json_agg(json_build_object('amount', c."amount", 'source', c."source")) FROM "OrderCollection" c WHERE c."orderId" = o."id") AS collections,
    (SELECT json_agg(json_build_object('id', l."id", 'sku', l."sku", 'quantity', l."quantity", 'status', l."status")) FROM "OrderLine" l WHERE l."orderId" = o."id") AS lines,
    (SELECT json_agg(json_build_object('id', s."id", 'fromStatus', s."fromStatus", 'toStatus', s."toStatus")) FROM "OrderStatusHistory" s WHERE s."orderId" = o."id") AS "statusHistory",
    (SELECT json_agg(json_build_object('id', d."id", 'event', d."event")) FROM "OrderDeliveryLog" d WHERE d."orderId" = o."id") AS deliveries,
    (SELECT json_build_object('consignmentId', cc."consignmentId", 'provider', cc."provider") FROM "CourierConsignment" cc WHERE cc."orderId" = o."id") AS consignment,
    (SELECT json_build_object('id', st."id", 'name', st."name") FROM "Store" st WHERE st."id" = o."storeId") AS store
  FROM "Order" o
  WHERE o."storeId" = $1
  ORDER BY o."createdAt" DESC, o."id" DESC
  LIMIT $2`;

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}
const round = (value) => Math.round(value * 10) / 10;

async function measureSequential(limit) {
  const times = [];
  let queries = 0;
  let bytes = 0;
  let rows = 0;
  for (let repeat = 0; repeat < REPEATS; repeat += 1) {
    const started = performance.now();
    const page = await client.query(PAGE_QUERY, [storeId, limit]);
    queries += 1;
    rows += page.rowCount;
    bytes += JSON.stringify(page.rows).length;
    const ids = page.rows.map((row) => row.id);
    for (const [, sql] of relations) {
      const result = await client.query(sql, [ids]);
      queries += 1;
      rows += result.rowCount;
      bytes += JSON.stringify(result.rows).length;
    }
    times.push(performance.now() - started);
  }
  return { queriesPerPage: queries / REPEATS, p50Ms: round(percentile(times, 50)), p95Ms: round(percentile(times, 95)), rowsPerPage: Math.round(rows / REPEATS), bytesPerPage: Math.round(bytes / REPEATS) };
}

async function measureParallel(limit) {
  const times = [];
  let queries = 0;
  let bytes = 0;
  let rows = 0;
  for (let repeat = 0; repeat < REPEATS; repeat += 1) {
    const started = performance.now();
    const page = await client.query(PAGE_QUERY, [storeId, limit]);
    queries += 1;
    rows += page.rowCount;
    bytes += JSON.stringify(page.rows).length;
    const ids = page.rows.map((row) => row.id);
    const results = await Promise.all(relations.map(([, sql]) => client.query(sql, [ids])));
    queries += relations.length;
    for (const result of results) {
      rows += result.rowCount;
      bytes += JSON.stringify(result.rows).length;
    }
    times.push(performance.now() - started);
  }
  return { queriesPerPage: queries / REPEATS, p50Ms: round(percentile(times, 50)), p95Ms: round(percentile(times, 95)), rowsPerPage: Math.round(rows / REPEATS), bytesPerPage: Math.round(bytes / REPEATS) };
}

async function measureJoined(limit) {
  const times = [];
  let bytes = 0;
  let rows = 0;
  for (let repeat = 0; repeat < REPEATS; repeat += 1) {
    const started = performance.now();
    const result = await client.query(JOINED_QUERY, [storeId, limit]);
    times.push(performance.now() - started);
    rows += result.rowCount;
    bytes += JSON.stringify(result.rows).length;
  }
  const plan = await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${JOINED_QUERY}`, [storeId, limit]);
  const json = plan.rows[0]['QUERY PLAN'][0];
  return {
    queriesPerPage: 1,
    p50Ms: round(percentile(times, 50)),
    p95Ms: round(percentile(times, 95)),
    rowsPerPage: Math.round(rows / REPEATS),
    bytesPerPage: Math.round(bytes / REPEATS),
    plan: { executionMs: round(json['Execution Time']), sharedHit: json.Plan['Shared Hit Blocks'], sharedRead: json.Plan['Shared Read Blocks'] },
  };
}

const results = [];
for (const limit of PAGE_SIZES) {
  results.push({
    pageSize: limit,
    sequentialPrismaStyle: await measureSequential(limit),
    parallelPrismaStyle: await measureParallel(limit),
    singleJoinedSql: await measureJoined(limit),
  });
}

const correctness = await (async () => {
  const limit = 25;
  const page = await client.query(PAGE_QUERY, [storeId, limit]);
  const ids = page.rows.map((row) => row.id);
  const joined = await client.query(JOINED_QUERY, [storeId, limit]);
  const lineCounts = (await client.query('SELECT "orderId", count(*)::int AS count FROM "OrderLine" WHERE "orderId" = ANY($1::text[]) GROUP BY 1', [ids])).rows;
  const countById = new Map(lineCounts.map((row) => [row.orderId, row.count]));
  const mismatches = joined.rows.filter((row) => (row.lines?.length ?? 0) !== (countById.get(row.id) ?? 0));
  return { pageSize: limit, idOrderMatches: page.rows.every((row, index) => row.id === joined.rows[index]?.id), lineCountMismatches: mismatches.length };
})();

console.log(JSON.stringify({ storeId, pageSizes: PAGE_SIZES, repeats: REPEATS, results, correctness }, null, 2));
await client.end();
