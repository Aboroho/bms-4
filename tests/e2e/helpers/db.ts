import { Client, type QueryResultRow } from 'pg';

/**
 * Read-only database access for E2E assertions (Stage 2).
 *
 * Safety contract:
 * - Only ever connects to the disposable E2E database. The URL must pass
 *   assertDisposableE2EUrl(): localhost, a database name containing both
 *   "e2e" and "test", and never the documented 55439 service port.
 * - Every helper here is SELECT-only. Business mutations go through the
 *   browser UI (or, for fixture setup, fixtures.ts which is explicitly
 *   marked as setup-only).
 */

const FORBIDDEN_PORT = 55439;

export function e2eDatabaseUrl(): string {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) {
    throw new Error('E2E tests require E2E_DATABASE_URL (set by scripts/e2e-browser.mjs).');
  }
  assertDisposableE2EUrl(url);
  return url;
}

export function assertDisposableE2EUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`E2E refusing non-URL database target: ${url.slice(0, 40)}…`);
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('E2E refusing non-PostgreSQL database URL.');
  }
  if (parsed.port === String(FORBIDDEN_PORT)) {
    throw new Error(`E2E refusing the documented test service on port ${FORBIDDEN_PORT}.`);
  }
  const host = parsed.hostname.toLowerCase();
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) {
    throw new Error(`E2E refusing non-local database host: ${host}`);
  }
  const name = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!/e2e/i.test(name) || !/test/i.test(name)) {
    throw new Error(`E2E refusing database "${name}": name must contain "e2e" and "test".`);
  }
}

let client: Client | null = null;

async function getClient(): Promise<Client> {
  if (!client) {
    client = new Client({ connectionString: e2eDatabaseUrl(), application_name: 'bms-e2e-assert' });
    await client.connect();
    client.on('error', () => {
      client = null;
    });
  }
  return client;
}

/** SELECT-only query. Throws if the statement is not a read. */
export async function query<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  const trimmed = sql.trim().replace(/^(--[^\n]*\n)+/, '');
  if (!/^select\b|^with\b/i.test(trimmed)) {
    throw new Error('E2E db.query only allows SELECT/WITH (read-only assertion layer).');
  }
  if (/;\s*\S/.test(trimmed.replace(/--[^\n]*/g, ''))) {
    throw new Error('E2E db.query allows exactly one statement.');
  }
  const c = await getClient();
  const res = await c.query<T>(trimmed, params as never[]);
  return res.rows;
}

export async function one<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []): Promise<T | null> {
  const rows = await query<T>(sql, params);
  return rows[0] ?? null;
}

export async function count(sql: string, params: unknown[] = []): Promise<number> {
  const row = await one<{ n: string }>(`SELECT COUNT(*) AS n FROM (${sql}) AS _count_src`, params);
  return row ? Number(row.n) : 0;
}

/**
 * SETUP-ONLY write access. Used exclusively by fixtures.ts to create initial
 * records (roles, users, products, opening stock documents) in the
 * disposable database. Business operations under test must never use this.
 */
export async function execSetup(sql: string, params: unknown[] = []): Promise<void> {
  const trimmed = sql.trim();
  if (!/^(insert|update|delete|with)\b/i.test(trimmed)) {
    throw new Error('execSetup only allows INSERT/UPDATE/DELETE (fixture setup).');
  }
  if (/;\s*\S/.test(trimmed.replace(/--[^\n]*/g, ''))) {
    throw new Error('execSetup allows exactly one statement.');
  }
  const c = await getClient();
  await c.query(trimmed, params as never[]);
}

export async function closeDb(): Promise<void> {
  if (client) {
    await client.end().catch(() => undefined);
    client = null;
  }
}

// ---------------------------------------------------------------------------
// Domain reads used by fixtures and assertions
// ---------------------------------------------------------------------------

export interface BalanceRow {
  bucket: string;
  quantity: number;
  storeId: string | null;
}

export async function stockItemIdForVariant(variantId: string): Promise<string> {
  const row = await one<{ id: string }>('SELECT id FROM "StockItem" WHERE "variantId" = $1', [variantId]);
  if (!row) throw new Error(`No StockItem for variant ${variantId}`);
  return row.id;
}

export async function stockItemIdForProduct(productId: string): Promise<string> {
  const row = await one<{ id: string }>('SELECT id FROM "StockItem" WHERE "productId" = $1 AND "variantId" IS NULL', [productId]);
  if (!row) throw new Error(`No StockItem for product ${productId}`);
  return row.id;
}

export async function balancesFor(stockItemId: string): Promise<BalanceRow[]> {
  return query<BalanceRow>(
    'SELECT bucket, quantity, "storeId" FROM "InventoryBalance" WHERE "stockItemId" = $1 ORDER BY bucket, "storeId"',
    [stockItemId],
  );
}

export async function balanceOf(stockItemId: string, bucket: string, storeId: string | null): Promise<number> {
  const row = await one<{ quantity: number }>(
    'SELECT quantity FROM "InventoryBalance" WHERE "stockItemId" = $1 AND bucket = $2 AND "storeId" IS NOT DISTINCT FROM $3',
    [stockItemId, bucket, storeId],
  );
  return row ? Number(row.quantity) : 0;
}

export async function seedStoresDb(): Promise<Array<{ id: string; name: string; code: string }>> {
  return query('SELECT id, name, code FROM "Store" WHERE "isActive" = true ORDER BY code');
}
