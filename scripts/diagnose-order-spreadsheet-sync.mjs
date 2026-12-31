#!/usr/bin/env node
/**
 * READ-ONLY diagnostic for the order → Google Sheets synchronization
 * pipeline. Verifies, against the LIVE DATABASE_URL, every precondition the
 * sync needs, and prints the exact fix (or the exact Dokploy cron
 * configuration) for whatever is missing. Never writes, never migrates,
 * never touches Google.
 *
 *   node scripts/diagnose-order-spreadsheet-sync.mjs
 *
 * Checks:
 *   1. Trigger functions exist (pg_proc).
 *   2. Enqueue triggers installed on Order / OrderLine (pg_trigger).
 *   3. Sync migrations applied (_prisma_migrations).
 *   4. Enabled profile + enabled destination per store (enqueue gate).
 *   5. Queue state: pending / parked / leased rows (is anything stuck?).
 *   6. Recent sync log outcomes (what did the worker actually do?).
 *   7. ORDER_SPREADSHEET_SYNC_CRON_SECRET presence/length (no value shown).
 */
import { Client } from 'pg';
import { loadEnv } from './env.mjs';

loadEnv(['.env.local', '.env']);

const ok = (label, detail = '') => console.log(`  ✓ ${label}${detail ? ` — ${detail}` : ''}`);
const bad = (label, detail = '') => console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`);
const warn = (label, detail = '') => console.log(`  ! ${label}${detail ? ` — ${detail}` : ''}`);

const DOKPLOY_BLOCK = `
    Required scheduler configuration (Dokploy → Cron Jobs, or any HTTP cron):

      Endpoint:    POST <your-bms-origin>/api/orders/cron/spreadsheet-sync?limit=25
      Method:      POST
      Header:      Authorization: Bearer <ORDER_SPREADSHEET_SYNC_CRON_SECRET>
      Interval:    every 1 minute (overlapping calls are safe — leased claims)
      Batch limit: 25 (1–100 supported; keep the default)
      Expected:    {"success":true,"data":{"claimed":N,"completed":N,"failed":N,
                    "conflicts":N,"parked":N,"deferred":N,"backlog":N}}

      Verify by hand (must print success with the fields above):

        curl -fsS -X POST \\
          -H "Authorization: Bearer $ORDER_SPREADSHEET_SYNC_CRON_SECRET" \\
          "https://YOUR-BMS-ORIGIN/api/orders/cron/spreadsheet-sync?limit=25"
`;

async function main() {
  const raw = process.env.DATABASE_URL;
  if (!raw) {
    console.error('DATABASE_URL is not set — point it at the environment you want to diagnose.');
    process.exit(1);
  }
  const url = new URL(raw);
  url.searchParams.delete('schema');
  const client = new Client({ connectionString: url.toString() });
  await client.connect();

  console.log('Order spreadsheet sync — pipeline diagnostic (read-only)\n');

  // 1+2. Trigger functions + installed triggers.
  const funcs = await client.query(
    `SELECT proname FROM pg_proc WHERE proname IN ('bms_enqueue_order_spreadsheet_sync', 'bms_order_spreadsheet_sync_row_trigger')`,
  );
  const functionNames = new Set(funcs.rows.map((r) => r.proname));
  if (functionNames.size === 2) ok('Trigger functions exist', 'bms_enqueue_order_spreadsheet_sync, bms_order_spreadsheet_sync_row_trigger');
  else bad('Trigger functions missing', 'apply prisma migrations (npx prisma migrate deploy)');

  const triggers = await client.query(
    `SELECT c.relname AS table_name, t.tgname
       FROM pg_trigger t JOIN pg_class c ON c."oid" = t."tgrelid"
      WHERE NOT t.tgisinternal AND t.tgname LIKE 'bms_order_spreadsheet_sync_%'`,
  );
  const installed = new Set(triggers.rows.map((r) => r.tgname));
  const required = [
    'bms_order_spreadsheet_sync_order',
    'bms_order_spreadsheet_sync_order_line',
    'bms_order_spreadsheet_sync_consignment',
    'bms_order_spreadsheet_sync_collectable',
  ];
  const missing = required.filter((name) => !installed.has(name));
  if (missing.length === 0) ok(`Enqueue triggers installed (${triggers.rows.length} total)`);
  else bad(`Triggers missing on the live database: ${missing.join(', ')}`, 'orders created before they are applied never queue — run migrations, then use "Sync existing orders" for old rows');

  // 3. Migrations recorded.
  const migrations = await client.query(
    `SELECT migration_name, finished_at FROM "_prisma_migrations" WHERE migration_name LIKE '%order_spreadsheet_sync%' ORDER BY migration_name`,
  );
  if (migrations.rows.length >= 3) ok('Sync migrations recorded', migrations.rows.map((r) => r.migration_name).join(', '));
  else warn(`Only ${migrations.rows.length}/3 sync migrations recorded`, migrations.rows.length === 0 ? 'the database has not been migrated for spreadsheet sync' : migrations.rows.map((r) => r.migration_name).join(', '));

  // 4. Enqueue gate per store.
  const gate = await client.query(
    `SELECT s.name AS store, s.id AS store_id, p."enabled" AS profile_enabled,
            (SELECT COUNT(*) FROM "OrderSpreadsheetDestination" d WHERE d."profileId" = p.id AND d."isEnabled" = true) AS enabled_destinations,
            (SELECT COUNT(*) FROM "OrderSpreadsheetDestination" d WHERE d."profileId" = p.id) AS destinations
       FROM "Store" s
       LEFT JOIN "OrderSpreadsheetProfile" p ON p."storeId" = s.id
      WHERE s."deletedAt" IS NULL AND s."isActive" = true
      ORDER BY s.name`,
  );
  for (const row of gate.rows) {
    if (!row.profile_enabled) {
      warn(`${row.store}: spreadsheet sync not configured (no profile)`, row.destinations > 0 ? 'profile disabled' : 'add a destination in Orders → Spreadsheet sync');
    } else if (Number(row.enabled_destinations) === 0) {
      bad(`${row.store}: profile enabled but NO enabled destination`, 'orders are created but never queued — enable a destination');
    } else {
      ok(`${row.store}: profile enabled, ${row.enabled_destinations} enabled destination(s)`);
    }
  }

  // 5. Queue state.
  const queue = await client.query(
    `SELECT COUNT(*) FILTER (WHERE q."isPending" AND q."parkedAt" IS NULL) AS pending,
            COUNT(*) FILTER (WHERE q."parkedAt" IS NOT NULL) AS parked,
            COUNT(*) FILTER (WHERE q."leaseUntil" > CURRENT_TIMESTAMP) AS leased
       FROM "OrderSpreadsheetSyncOutbox" q`,
  );
  const { pending, parked, leased } = queue.rows[0];
  if (Number(pending) === 0 && Number(parked) === 0) ok('Queue empty — every enqueued order has been processed');
  else {
    if (Number(pending) > 0) warn(`${pending} pending row(s)`, Number(leased) > 0 ? `${leased} currently leased by a worker` : 'waiting for a worker claim');
    if (Number(parked) > 0) warn(`${parked} parked row(s)`, 'permanent failures/conflicts — fix the destination and use "Retry failed"');
  }

  // 6. Recent outcomes.
  const logs = await client.query(
    `SELECT outcome, operation, "orderCode", "worksheetTitle", "errorCode", "errorMessage", "createdAt"
       FROM "OrderSpreadsheetSyncLog" ORDER BY "createdAt" DESC LIMIT 8`,
  );
  if (logs.rows.length === 0) warn('No sync attempts logged yet', 'nothing has ever reached the worker');
  else {
    console.log(`  Last ${logs.rows.length} sync attempts:`);
    for (const row of logs.rows) {
      console.log(`    [${row.outcome}] ${row.orderCode ?? '?'} → ${row.worksheetTitle ?? '?'} (${row.operation})${row.errorMessage ? ` — ${row.errorMessage}` : ''} @ ${row.createdAt.toISOString()}`);
    }
  }

  // 7. Cron secret (presence/length only — never print the value).
  const secret = process.env.ORDER_SPREADSHEET_SYNC_CRON_SECRET?.trim();
  if (!secret) bad('ORDER_SPREADSHEET_SYNC_CRON_SECRET not set in this process env', 'the endpoint fails closed (503) until it is configured');
  else if (Buffer.byteLength(secret, 'utf8') < 32) bad('ORDER_SPREADSHEET_SYNC_CRON_SECRET shorter than 32 bytes', 'generate one: openssl rand -hex 32');
  else {
    ok('ORDER_SPREADSHEET_SYNC_CRON_SECRET configured (≥32 bytes)', 'endpoint will accept a matching Bearer token');
    console.log(DOKPLOY_BLOCK);
    console.log('    NOTE: the secret being set does NOT start a scheduler — confirm the cron job exists in Dokploy and that the pending count above decreases.');
  }

  await client.end();
}

main().catch((error) => {
  console.error('Diagnostic failed:', error instanceof Error ? error.message : error);
  process.exit(1);
});
