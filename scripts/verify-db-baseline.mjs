#!/usr/bin/env node
/**
 * Verifies that a PostgreSQL database was fully initialised by the checked-in
 * Prisma baseline migration — including the database-only objects the Prisma
 * schema cannot express (custom CHECK constraint, partial unique index, and
 * the order-cache invalidation functions/triggers).
 *
 * Usage: DATABASE_URL=postgresql://... node scripts/verify-db-baseline.mjs
 * (falls back to `.env` / `.env.test` via scripts/env.mjs, like other scripts)
 *
 * Exit code 0 when every expected object exists; 1 otherwise, listing all
 * missing objects. This proves the baseline is sufficient to initialise a
 * first-production database from empty — `migrate deploy` exit code alone
 * does not.
 */
import { Client } from 'pg';
import { loadEnv } from './env.mjs';

loadEnv(['.env', '.env.test']);

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('DATABASE_URL is required (point it at the freshly migrated database).');
  process.exit(1);
}

// Tables every later migration added or the schema requires; the full table
// count is asserted separately so a silently dropped model fails loudly.
const EXPECTED_TABLES = [
  'User', 'Store', 'Order', 'OrderLine', 'Purchase', 'InventoryMovement',
  'InventoryAdjustment', 'Transfer', 'ReadyParcelBatch', 'OrderCacheOutbox',
  'CommunicationAccount', 'CommunicationMessage', 'CommunicationPendingStatus',
  'CommunicationConversation', 'CommunicationAttachment',
  'MediaFolder', 'MediaAsset', 'MediaReference', 'MediaAlias',
  'OrderSpreadsheetProfile', 'OrderSpreadsheetDestination', 'OrderSpreadsheetSyncOutbox', 'OrderSpreadsheetSyncState', 'OrderSpreadsheetSyncLog',
  'Role', 'RolePermission', 'UserStoreRole', 'Permission',
];

const EXPECTED_ENUMS = [
  'OrderStatus', 'OrderChannel', 'InventoryBucket', 'PurchaseStatus',
  'TransferStatus', 'CommunicationPlatform', 'MediaStorageProvider',
  'ReadyParcelBatchStatus', 'PermissionScope',
];

const EXPECTED_COLUMNS = [
  ['CommunicationAccount', 'webhookStatus'],
  ['CommunicationAccount', 'removedAt'],
  ['CommunicationMessage', 'replyToMessageId'],
  ['CommunicationMessage', 'templateName'],
  ['CommunicationAttachment', 'storageKey'],
  ['CommunicationConversation', 'metaInboxSelectedItemId'],
  ['MediaAsset', 'storageKey'],
];

const EXPECTED_FUNCTIONS = ['bms_enqueue_order_cache_invalidation', 'bms_order_cache_row_trigger', 'bms_enqueue_order_spreadsheet_sync', 'bms_order_spreadsheet_sync_row_trigger'];
const EXPECTED_TRIGGER_COUNT = 19;
const EXPECTED_CONSTRAINT = 'InventoryMovement_exact_typed_line_ref';
const EXPECTED_PARTIAL_INDEX = 'ReadyParcelBatch_one_unfinished_per_store';

const client = new Client({ connectionString });
await client.connect();
const missing = [];
try {
  const tables = await client.query(
    `SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = 'public'`,
  );
  const tableNames = new Set(tables.rows.map((r) => r.tablename));
  for (const table of EXPECTED_TABLES) {
    if (!tableNames.has(table)) missing.push(`table ${table}`);
  }
  // 121 Prisma models + _prisma_migrations.
  if (tableNames.size < 122) missing.push(`table count (expected >= 122, found ${tableNames.size})`);

  const enums = await client.query(
    `SELECT typname FROM pg_catalog.pg_type t
     JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname = 'public' AND t.typtype = 'e'`,
  );
  const enumNames = new Set(enums.rows.map((r) => r.typname));
  for (const e of EXPECTED_ENUMS) {
    if (!enumNames.has(e)) missing.push(`enum ${e}`);
  }

  const columns = await client.query(
    `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'`,
  );
  const columnSet = new Set(columns.rows.map((r) => `${r.table_name}.${r.column_name}`));
  for (const [table, column] of EXPECTED_COLUMNS) {
    if (!columnSet.has(`${table}.${column}`)) missing.push(`column ${table}.${column}`);
  }

  const constraints = await client.query(
    `SELECT conname FROM pg_catalog.pg_constraint WHERE conname = $1`,
    [EXPECTED_CONSTRAINT],
  );
  if (constraints.rows.length === 0) missing.push(`check constraint ${EXPECTED_CONSTRAINT}`);

  const indexes = await client.query(
    `SELECT indexname, indexdef FROM pg_catalog.pg_indexes WHERE schemaname = 'public' AND indexname = $1`,
    [EXPECTED_PARTIAL_INDEX],
  );
  if (indexes.rows.length === 0) missing.push(`partial index ${EXPECTED_PARTIAL_INDEX}`);
  else if (!/WHERE/i.test(indexes.rows[0].indexdef)) missing.push(`partial index ${EXPECTED_PARTIAL_INDEX} (not partial)`);

  const functions = await client.query(
    `SELECT proname FROM pg_catalog.pg_proc p
     JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = ANY($1)`,
    [EXPECTED_FUNCTIONS],
  );
  const functionNames = new Set(functions.rows.map((r) => r.proname));
  for (const fn of EXPECTED_FUNCTIONS) {
    if (!functionNames.has(fn)) missing.push(`function ${fn}`);
  }

  const triggers = await client.query(
    `SELECT count(*)::int AS n FROM pg_catalog.pg_trigger WHERE tgname LIKE 'bms_order_cache_%' AND NOT tgisinternal`,
  );
  if (triggers.rows[0].n !== EXPECTED_TRIGGER_COUNT) {
    missing.push(`bms_order_cache_* triggers (expected ${EXPECTED_TRIGGER_COUNT}, found ${triggers.rows[0].n})`);
  }
} finally {
  await client.end();
}

if (missing.length > 0) {
  console.error(`Baseline verification FAILED; missing:\n  - ${missing.join('\n  - ')}`);
  process.exit(1);
}
console.log('Baseline verification passed: schema tables/enums/columns and all database-only objects are present.');
