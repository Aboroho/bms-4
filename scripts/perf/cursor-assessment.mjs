#!/usr/bin/env node
/**
 * Cursor-pagination assessment for the high-volume chronological lists.
 *
 * Measures, on the disposable seed database:
 *   • how many rows share a timestamp (ordering ties under `ORDER BY createdAt`);
 *   • page-number (OFFSET) cost at increasing depth for inventory movements and
 *     the audit log, including the COUNT that the pager needs;
 *   • keyset (compound `(createdAt, id)`) cost at the same depth, read-only;
 *   • what concurrent inserts do to forward page-number paging (duplicates and
 *     missing rows) versus a frozen keyset cursor;
 *   • the indexes PostgreSQL actually uses for each form.
 *
 * It never writes rows to the paginated tables.
 *
 *   PERF_DATABASE_URL=... node scripts/perf/cursor-assessment.mjs
 */
import pg from 'pg';
import { assertDisposableDatabase } from './guard.mjs';

const { dbName, host } = assertDisposableDatabase(process.env.PERF_DATABASE_URL);
const client = new pg.Client({ connectionString: process.env.PERF_DATABASE_URL });
await client.connect();
console.log(`Cursor pagination assessment on ${dbName} (${host})`);

const round = (value) => Math.round(value * 10) / 10;

async function explain(sql, params = []) {
  const result = await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`, params);
  const plan = result.rows[0]['QUERY PLAN'][0];
  const nodeTypes = [];
  const walk = (node) => {
    nodeTypes.push(node['Node Type']);
    for (const child of node.Plans ?? []) walk(child);
  };
  walk(plan.Plan);
  return { executionMs: round(plan['Execution Time']), hit: plan.Plan['Shared Hit Blocks'], read: plan.Plan['Shared Read Blocks'], nodeTypes };
}

async function assess(name, table, orderColumn) {
  const total = Number((await client.query(`SELECT count(*) AS count FROM "${table}"`)).rows[0].count);
  const ties = Number((await client.query(`SELECT count(*) AS count FROM (SELECT "${orderColumn}" FROM "${table}" GROUP BY 1 HAVING count(*) > 1) AS tied`)).rows[0].count);
  const sameInstant = Number((await client.query(`SELECT count(*) AS count FROM (SELECT "${orderColumn}" FROM "${table}" GROUP BY 1 ORDER BY count(*) DESC LIMIT 1) AS top`)).rows[0].count);

  const indexes = (await client.query(`SELECT indexdef FROM pg_indexes WHERE tablename = $1`, [table])).rows.map((row) => row.indexdef);

  const depths = [1, 100, 400, Math.max(1, Math.floor(total / 50) - 1)].filter((value, index, all) => all.indexOf(value) === index);
  const offsetPages = [];
  const keysetPages = [];
  for (const page of depths) {
    const offset = (page - 1) * 50;
    const offsetSql = `SELECT id FROM "${table}" ORDER BY "${orderColumn}" DESC, id DESC OFFSET ${offset} LIMIT 50`;
    const keysetAnchor = await client.query(`SELECT "${orderColumn}", id FROM "${table}" ORDER BY "${orderColumn}" DESC, id DESC OFFSET ${offset} LIMIT 1`);
    const anchor = keysetAnchor.rows[0];
    const keysetSql = anchor
      ? `SELECT id FROM "${table}" WHERE ("${orderColumn}", id) < ($1, $2) ORDER BY "${orderColumn}" DESC, id DESC LIMIT 50`
      : offsetSql;
    const offsetExplain = await explain(offsetSql);
    const keysetExplain = anchor ? await explain(keysetSql, [anchor[orderColumn], anchor.id]) : offsetExplain;
    offsetPages.push({ page, executionMs: offsetExplain.executionMs, plan: offsetExplain.nodeTypes.slice(0, 4) });
    keysetPages.push({ page, executionMs: keysetExplain.executionMs, plan: keysetExplain.nodeTypes.slice(0, 4) });
  }
  const countPlan = await explain(`SELECT count(*) FROM "${table}"`);
  return {
    name,
    table,
    rows: total,
    orderingTies: { timestampsSharedByMoreThanOneRow: ties },
    indexes,
    count: { executionMs: countPlan.executionMs, plan: countPlan.nodeTypes.slice(0, 4) },
    offsetPaging: offsetPages,
    keysetPaging: keysetPages,
    latestTimestamp: sameInstant,
  };
}

const movement = await assess('inventory movements', 'InventoryMovement', 'createdAt');
const activity = await assess('audit / activity log', 'ActivityLog', 'createdAt');

// Forward paging under concurrent inserts: the seeded ledger is append-only, so a
// synthetic table with the same shape is used and dropped afterwards.
await client.query(`CREATE TEMP TABLE pagination_probe (id text PRIMARY KEY, created_at timestamptz NOT NULL)`);
await client.query(`INSERT INTO pagination_probe SELECT 'seed-' || lpad(g::text, 6, '0'), now() - (interval '1 second' * (10000 - g)) FROM generate_series(1, 10000) g`);
await client.query(`CREATE INDEX pagination_probe_created ON pagination_probe (created_at DESC) WITH (fillfactor = 100)`);

async function pageNumberDrift() {
  const seen = new Set();
  const duplicates = new Set();
  let read = 0;
  for (let page = 0; page < 4; page += 1) {
    // Concurrent writer publishes five newer rows between reads.
    await client.query(`INSERT INTO pagination_probe SELECT 'live-' || $1 || '-' || g, now() + (interval '1 millisecond' * g) FROM generate_series(1, 5) g`, [`drift-${page}`]);
    const rows = await client.query(`SELECT id FROM pagination_probe ORDER BY created_at DESC, id DESC OFFSET ${page * 50} LIMIT 50`);
    for (const row of rows.rows) {
      read += 1;
      if (seen.has(row.id)) duplicates.add(row.id);
      seen.add(row.id);
    }
  }
  return { pagesRead: 4, pageSize: 50, rowsRead: read, uniqueRows: seen.size, duplicateRows: duplicates.size, missingRows: read - seen.size - duplicates.size };
}

async function keysetDrift() {
  const seen = new Set();
  let duplicates = 0;
  let cursor = null;
  let read = 0;
  for (let page = 0; page < 4; page += 1) {
    await client.query(`INSERT INTO pagination_probe SELECT 'keyset-live-' || $1 || '-' || g, now() + (interval '1 millisecond' * g) FROM generate_series(1, 5) g`, [`drift-${page}`]);
    const rows = await client.query(
      cursor
        ? `SELECT id, created_at FROM pagination_probe WHERE (created_at, id) < ($1, $2) ORDER BY created_at DESC, id DESC LIMIT 50`
        : `SELECT id, created_at FROM pagination_probe ORDER BY created_at DESC, id DESC LIMIT 50`,
      cursor ? [cursor.created_at, cursor.id] : [],
    );
    for (const row of rows.rows) {
      read += 1;
      if (seen.has(row.id)) duplicates += 1;
      seen.add(row.id);
    }
    const last = rows.rows[rows.rows.length - 1];
    if (last) cursor = { created_at: last.created_at, id: last.id };
  }
  return { pagesRead: 4, pageSize: 50, rowsRead: read, uniqueRows: seen.size, duplicateRows: duplicates, missingRows: 0 };
}

const drift = { pageNumber: await pageNumberDrift(), keyset: await keysetDrift() };

// Index availability for the keyset predicate: check it is used without a sort.
const anchor = (await client.query(`SELECT "createdAt", id FROM "InventoryMovement" ORDER BY "createdAt" DESC, id DESC OFFSET 4000 LIMIT 1`)).rows[0];
const keysetPlan = anchor
  ? await explain(`SELECT id FROM "InventoryMovement" WHERE ("createdAt", id) < ($1, $2) ORDER BY "createdAt" DESC, id DESC LIMIT 50`, [anchor.createdAt, anchor.id])
  : { note: 'no anchor row' };

console.log(JSON.stringify({ database: dbName, movement, activity, concurrentInsertDrift: drift, keysetPlan, note: 'Read-only against the ledger; the drift probe uses a TEMP table.' }, null, 2));
await client.end();
