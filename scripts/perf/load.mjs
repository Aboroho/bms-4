#!/usr/bin/env node
/**
 * Concurrency and connection-pool load test.
 *
 * Drives the production server over HTTP with real signed-in sessions and a
 * weighted mix of the audited screens' queries, then a deterministic write and
 * reservation-safety phase. It never calls a courier or payment provider.
 *
 *   PERF_BASE_URL=http://127.0.0.1:3101 \
 *   PERF_DATABASE_URL=postgresql://... \
 *   node scripts/perf/load.mjs
 *
 * Env knobs: PERF_LEVELS=5,10,25,50  PERF_PHASE_MS=15000  PERF_WRITE_MS=10000
 *            PERF_PASSWORD=Admin@12345  PERF_EMAIL=admin@bms.local
 *            PERF_SERVER_PID  (optional; otherwise discovered)
 */
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import pg from 'pg';
import { assertDisposableDatabase } from './guard.mjs';

const BASE = process.env.PERF_BASE_URL ?? 'http://127.0.0.1:3101';
const EMAIL = process.env.PERF_EMAIL ?? 'admin@bms.local';
const PASSWORD = process.env.PERF_PASSWORD ?? 'Admin@12345';
const LEVELS = (process.env.PERF_LEVELS ?? '5,10,25,50').split(',').map((value) => Number(value.trim())).filter((value) => Number.isFinite(value) && value > 0);
const PHASE_MS = Number(process.env.PERF_PHASE_MS ?? 15_000);
const WRITE_MS = Number(process.env.PERF_WRITE_MS ?? 10_000);
const { dbName, host } = assertDisposableDatabase(process.env.PERF_DATABASE_URL);
console.log(`Load test against ${BASE} using database ${dbName} on ${host}`);

const db = new pg.Client({ connectionString: process.env.PERF_DATABASE_URL });
await db.connect();

function serverPid() {
  if (process.env.PERF_SERVER_PID) return Number(process.env.PERF_SERVER_PID);
  try {
    // Prefer the actual server process over the npm/sh wrappers.
    return Number(execSync("pgrep -f 'next-server' | head -1", { encoding: 'utf8' }).trim());
  } catch {
    return null;
  }
}
const server = serverPid();
function serverCpuSeconds() {
  if (!server) return null;
  try {
    const stat = readFileSync(`/proc/${server}/stat`, 'utf8').split(' ');
    return (Number(stat[13]) + Number(stat[14])) / 100;
  } catch {
    return null;
  }
}

function serverMemoryMb() {
  if (!server) return null;
  try {
    const status = readFileSync(`/proc/${server}/status`, 'utf8');
    const rss = /VmRSS:\s+(\d+) kB/.exec(status);
    return rss ? Math.round(Number(rss[1]) / 1024) : null;
  } catch {
    return null;
  }
}

async function signIn(index) {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const cookie = await attemptSignIn(index);
    if (cookie) return cookie;
    console.log(`  sign-in rate limited (HTTP 429); waiting 15 s`);
    await new Promise((resolve) => setTimeout(resolve, 15_000));
  }
  throw new Error('sign-in kept returning 429');
}

async function attemptSignIn(index) {
  const response = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    redirect: 'manual',
  });
  if (response.status === 429) return null;
  if (!response.ok) throw new Error(`sign-in failed for user ${index}: ${response.status} ${await response.text().catch(() => '')}`);
  const cookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  if (cookies.length === 0) throw new Error('sign-in returned no session cookie');
  return cookies.map((cookie) => cookie.split(';', 1)[0]).join('; ');
}

async function apiGet(cookie, path) {
  const started = performance.now();
  let status = 0;
  try {
    const response = await fetch(`${BASE}${path}`, { headers: { cookie, accept: 'application/json' } });
    status = response.status;
    await response.arrayBuffer();
  } catch {
    status = 0;
  }
  return { ms: performance.now() - started, status, path };
}

async function apiPost(cookie, path, body) {
  const started = performance.now();
  let status = 0;
  let payload = null;
  try {
    const response = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', accept: 'application/json', origin: BASE },
      body: JSON.stringify(body),
    });
    status = response.status;
    payload = await response.json().catch(() => null);
  } catch {
    status = 0;
  }
  return { ms: performance.now() - started, status, payload, path };
}

const fixtures = (await db.query(`
  SELECT
    (SELECT id FROM "Store" WHERE "isActive" = true ORDER BY code LIMIT 1) AS store_id,
    (SELECT id FROM "StockItem" WHERE "isActive" = true ORDER BY id LIMIT 1) AS stock_item_id,
    (SELECT code FROM "Order" ORDER BY "createdAt" DESC LIMIT 1) AS order_code,
    (SELECT id FROM "Order" ORDER BY "createdAt" DESC LIMIT 1) AS order_id,
    (SELECT "categoryId" FROM "Product" WHERE "categoryId" IS NOT NULL LIMIT 1) AS category_id
`)).rows[0];
if (!fixtures.store_id || !fixtures.stock_item_id) throw new Error('Seed data missing (store or stock item)');

const READ_SCENARIOS = [
  { name: 'order list', path: '/api/v1/queries/orders?page=1&pageSize=25' },
  { name: 'order detail', path: `/api/v1/queries/orders?id=${fixtures.order_id}` },
  { name: 'customer lookup', path: '/api/v1/queries/customers?page=1&pageSize=25' },
  { name: 'product search', path: '/api/v1/queries/products?page=1&pageSize=25&q=Perf' },
  { name: 'inventory', path: '/api/v1/queries/inventory?page=1&pageSize=25' },
  { name: 'inventory movements', path: `/api/v1/queries/inventory/movements?storeId=${fixtures.store_id}&stockItemId=${fixtures.stock_item_id}&take=20` },
  { name: 'courier payments', path: '/api/v1/queries/payments?page=1&pageSize=20' },
  { name: 'dashboard', path: '/api/v1/queries/overview' },
];

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}
const round = (value) => Math.round(value * 10) / 10;

async function sampleDb() {
  const activity = await db.query(`
    SELECT
      count(*) FILTER (WHERE state = 'active' AND pid <> pg_backend_pid()) AS active,
      count(*) FILTER (WHERE state = 'idle') AS idle,
      count(*) FILTER (WHERE wait_event_type = 'Lock') AS lock_wait,
      count(*) FILTER (WHERE wait_event IS NOT NULL AND state = 'active') AS waiting,
      count(DISTINCT pid) AS backends
    FROM pg_stat_activity WHERE datname = current_database()
  `);
  return activity.rows[0];
}

// Better Auth rate-limits parallel sign-ins (HTTP 429), so the load generator
// signs in once and reuses that session for every virtual user. Session
// validation still happens per request; only the sign-in burst is not modelled.
const sessionCookie = await signIn(0);

async function runPhase(concurrency) {
  const cookies = Array.from({ length: concurrency }, () => sessionCookie);
  const latencies = [];
  const failures = [];
  const perScenario = new Map();
  let samples = 0;
  let dbActive = 0;
  let dbIdle = 0;
  let dbWaiting = 0;
  let dbBackends = 0;
  let memoryPeak = 0;
  const startStats = (await db.query(`SELECT sum(xact_commit) AS commits, sum(blks_hit) AS hits, sum(blks_read) AS reads FROM pg_stat_database WHERE datname = current_database()`)).rows[0];
  const deadline = Date.now() + PHASE_MS;
  let memorySum = 0;
  let memoryCount = 0;
  const cpuStart = serverCpuSeconds();
  const sampler = setInterval(async () => {
    try {
      const sample = await sampleDb();
      samples += 1;
      dbActive = Math.max(dbActive, Number(sample.active));
      dbIdle = Math.max(dbIdle, Number(sample.idle));
      dbWaiting = Math.max(dbWaiting, Number(sample.waiting));
      dbBackends = Math.max(dbBackends, Number(sample.backends));
      const memory = serverMemoryMb();
      if (memory !== null) {
        memorySum += memory;
        memoryCount += 1;
        memoryPeak = Math.max(memoryPeak, memory);
      }
    } catch {
      /* sampling is best-effort */
    }
  }, 100);

  await Promise.all(cookies.map(async (cookie, workerIndex) => {
    let iteration = 0;
    while (Date.now() < deadline) {
      const scenario = READ_SCENARIOS[(workerIndex + iteration) % READ_SCENARIOS.length];
      const result = await apiGet(cookie, scenario.path);
      latencies.push(result.ms);
      if (result.status < 200 || result.status >= 400) failures.push({ scenario: scenario.name, status: result.status });
      const bucket = perScenario.get(scenario.name) ?? { count: 0, total: 0, failures: 0, samples: [] };
      bucket.count += 1;
      bucket.total += result.ms;
      bucket.samples.push(result.ms);
      if (result.status < 200 || result.status >= 400) bucket.failures += 1;
      perScenario.set(scenario.name, bucket);
      iteration += 1;
    }
  }));
  clearInterval(sampler);

  const cpuEnd = serverCpuSeconds();
  const endStats = (await db.query(`SELECT sum(xact_commit) AS commits, sum(blks_hit) AS hits, sum(blks_read) AS reads FROM pg_stat_database WHERE datname = current_database()`)).rows[0];
  const rounds = Math.ceil(PHASE_MS / 100);
  return {
    concurrency,
    durationMs: PHASE_MS,
    requests: latencies.length,
    requestsPerSecond: round((latencies.length / PHASE_MS) * 1000),
    latency: {
      p50: round(percentile(latencies, 50)),
      p95: round(percentile(latencies, 95)),
      p99: round(percentile(latencies, 99)),
      max: round(Math.max(...latencies, 0)),
    },
    errorRate: round((failures.length / Math.max(1, latencies.length)) * 100),
    failures: failures.slice(0, 20),
    scenarios: [...perScenario.entries()].map(([name, bucket]) => ({
      name,
      requests: bucket.count,
      p50: round(percentile(bucket.samples, 50)),
      p95: round(percentile(bucket.samples, 95)),
      failures: bucket.failures,
    })),
    database: {
      maxActive: dbActive,
      maxIdle: dbIdle,
      maxWaiting: dbWaiting,
      maxBackends: dbBackends,
      samples,
      expectedSamples: rounds,
      commits: Number(endStats.commits) - Number(startStats.commits),
      blocksHit: Number(endStats.hits) - Number(startStats.hits),
      blocksRead: Number(endStats.reads) - Number(startStats.reads),
    },
    serverCpu: {
      seconds: cpuStart !== null && cpuEnd !== null ? Math.round((cpuEnd - cpuStart) * 100) / 100 : null,
      cores: cpuStart !== null && cpuEnd !== null ? Math.round(((cpuEnd - cpuStart) / (PHASE_MS / 1000)) * 100) / 100 : null,
    },
    serverMemory: {
      sampleCount: memoryCount,
      averageMb: memoryCount ? Math.round(memorySum / memoryCount) : null,
      peakMb: memoryPeak || null,
    },
    redis: { status: 'not-available', note: 'No Redis/Valkey binary in the sandbox; see cache comparison report.' },
  };
}

const phases = [];
for (const level of LEVELS) {
  console.log(`• read phase: ${level} concurrent users for ${PHASE_MS} ms`);
  phases.push(await runPhase(level));
}

// The variant with the most Available stock, used for write and safety phases.
const stockedItem = (await db.query(
  `SELECT "stockItemId", "quantity" FROM "InventoryBalance" WHERE "storeId" = $1 AND bucket = 'AVAILABLE' ORDER BY quantity DESC LIMIT 1`,
  [fixtures.store_id],
)).rows[0];
const writeItemId = stockedItem?.stockItemId ?? fixtures.stock_item_id;
const writeAvailable = Number(stockedItem?.quantity ?? 0);

// Mixed writes at a fixed concurrency: order creation, adjustment posting.
async function runWritePhase(concurrency) {
  const cookie = sessionCookie;
  const token = `perf-load-${Date.now()}`;
  const results = { attempted: 0, succeeded: 0, failed: 0, errors: [], sampleIds: [] };
  const started = Date.now();
  await Promise.all(Array.from({ length: concurrency }, async (_, worker) => {
    let index = 0;
    while (Date.now() - started < WRITE_MS) {
      // Adjustments need stock on the chosen variant; without it only orders run.
      const kind = writeAvailable < 8 ? 'order' : (worker + index) % 2 === 0 ? 'order' : 'adjustment';
      const idempotencyKey = `${token}-${worker}-${index}`;
      const damaged = kind === 'adjustment' && index % 2 === 0;
      const body = kind === 'order'
        ? {
            storeId: fixtures.store_id,
            channel: 'FACEBOOK',
            orderDate: '',
            customerId: null,
            customerName: `Perf Load ${idempotencyKey}`,
            customerPhone: `017${String(worker * 1000 + index).padStart(8, '0')}`,
            customerAltPhone: null,
            saveCustomer: false,
            deliveryAddress: 'Load test address',
            deliveryDistrict: 'Bogura',
            deliveryUpazila: 'Sadar',
            deliveryNote: null,
            internalNote: null,
            courierNote: null,
            lines: [{ stockItemId: fixtures.stock_item_id, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
            deliveryCharge: '60.00',
            orderDiscountType: null,
            orderDiscountValue: null,
            amountPaid: null,
            idempotencyKey,
          }
        : {
            storeId: fixtures.store_id,
            reasonKind: 'OTHER',
            reason: `Perf load adjustment ${idempotencyKey}`,
            lines: [
              damaged
                ? { stockItemId: writeItemId, sourceBucket: 'AVAILABLE', destinationBucket: 'DAMAGED', quantity: 1, reason: 'Load test' }
                : { stockItemId: writeItemId, sourceBucket: 'DAMAGED', destinationBucket: 'AVAILABLE', quantity: 1, reason: 'Load test' },
            ],
            post: true,
            idempotencyKey,
          };
      results.attempted += 1;
      const path = kind === 'order' ? '/api/v1/actions/orders/create' : '/api/v1/actions/inventory/adjustments/create';
      const response = await apiPost(cookie, path, body);
      if (response.status >= 200 && response.status < 300 && response.payload?.ok !== false) {
        results.succeeded += 1;
        const id = response.payload?.data?.id ?? response.payload?.data?.orderId ?? null;
        if (id && results.sampleIds.length < 10) results.sampleIds.push(id);
      } else {
        results.failed += 1;
        if (results.errors.length < 10) results.errors.push({ status: response.status, payload: response.payload?.error ?? response.payload });
      }
      index += 1;
    }
  }));
  const movementCount = Number((await db.query(`SELECT count(*) AS count FROM "InventoryMovement" WHERE "operationId" LIKE 'perf-%' OR "createdAt" > now() - interval '5 minutes'`)).rows[0].count);
  return { concurrency, durationMs: WRITE_MS, stockItemId: writeItemId, availableAtStart: writeAvailable, adjustmentsEnabled: writeAvailable >= 8, ...results, movementCount };
}

// Reservation safety: limited stock, concurrent confirmations.
async function reservationSafety() {
  // Use the variant with the most Available stock so the race is actually
  // exercised (a zero-stock item would just fail every confirmation).
  const itemId = writeItemId;
  const stock = (await db.query(`SELECT "quantity" FROM "InventoryBalance" WHERE "stockItemId" = $1 AND "storeId" = $2 AND bucket = 'AVAILABLE'`, [itemId, fixtures.store_id])).rows[0];
  if (!stock) return { status: 'not-applicable', note: 'No AVAILABLE balance row for the fixture item' };
  const cookie = sessionCookie;
  let available = Number(stock.quantity);
  // Cap the position at 5 Available so eight concurrent confirmations cannot all
  // succeed; the excess moves to Damaged (perf database only).
  if (available > 5) {
    const excess = available - 5;
    const capped = await apiPost(cookie, '/api/v1/actions/inventory/adjustments/create', {
      storeId: fixtures.store_id,
      reasonKind: 'OTHER',
      reason: `Cap stock for the reservation-safety test (${excess} units to damaged)`,
      lines: [{ stockItemId: itemId, sourceBucket: 'AVAILABLE', destinationBucket: 'DAMAGED', quantity: excess, reason: 'Reservation safety fixture' }],
      post: true,
      idempotencyKey: `reservation-safety-cap-${Date.now()}`,
    });
    if (capped.status < 200 || capped.status >= 300) {
      return { status: 'not-tested', note: `could not cap stock: HTTP ${capped.status}`, availableBefore: available };
    }
    available = 5;
  }
  const orderCount = Math.min(8, Math.max(2, available + 2));
  const created = [];
  for (let index = 0; index < orderCount; index += 1) {
    const response = await apiPost(cookie, '/api/v1/actions/orders/create', {
      storeId: fixtures.store_id,
      channel: 'FACEBOOK',
      orderDate: '',
      customerId: null,
      customerName: `Reservation safety ${index}`,
      customerPhone: `018${String(900000 + index).padStart(8, '0')}`,
      customerAltPhone: null,
      saveCustomer: false,
      deliveryAddress: 'Reservation address',
      deliveryDistrict: 'Bogura',
      deliveryUpazila: 'Sadar',
      deliveryNote: null,
      internalNote: null,
      courierNote: null,
      lines: [{ stockItemId: itemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
      deliveryCharge: '60.00',
      orderDiscountType: null,
      orderDiscountValue: null,
      amountPaid: null,
      idempotencyKey: `reservation-safety-${Date.now()}-${index}`,
    });
    const id = response.payload?.data?.id ?? response.payload?.data?.orderId ?? null;
    if (id) created.push(id);
  }
  const confirmations = await Promise.all(created.map(async (orderId) => {
    const response = await apiPost(cookie, '/api/v1/actions/orders/change-status', { orderId, status: 'CONFIRMED', reason: 'Reservation safety test' });
    return { orderId, status: response.status, ok: response.status >= 200 && response.status < 300 };
  }));
  const after = (await db.query(`SELECT "quantity" FROM "InventoryBalance" WHERE "stockItemId" = $1 AND "storeId" = $2 AND bucket = 'AVAILABLE'`, [itemId, fixtures.store_id])).rows[0];
  const booked = (await db.query(`SELECT "quantity" FROM "InventoryBalance" WHERE "stockItemId" = $1 AND "storeId" = $2 AND bucket = 'BOOKED'`, [itemId, fixtures.store_id])).rows[0];
  const negative = await db.query(`SELECT count(*) AS count FROM "InventoryBalance" WHERE "quantity" < 0 AND "storeId" = $1`, [fixtures.store_id]);
  return {
    status: 'tested',
    stockItemId: itemId,
    availableBefore: available,
    ordersCreated: created.length,
    confirmed: confirmations.filter((entry) => entry.ok).length,
    confirmFailures: confirmations.filter((entry) => !entry.ok).length,
    availableAfter: after ? Number(after.quantity) : null,
    bookedAfter: booked ? Number(booked.quantity) : null,
    negativeBalances: Number(negative.rows[0].count),
    ok: Number(negative.rows[0].count) === 0 && after && Number(after.quantity) >= 0 && confirmations.filter((entry) => entry.ok).length <= available,
  };
}

console.log(`• mixed write phase: 10 concurrent users for ${WRITE_MS} ms`);
const writes = await runWritePhase(10);
console.log('• reservation safety');
const safety = await reservationSafety();

await db.end();
console.log(JSON.stringify({ baseUrl: BASE, database: dbName, readPhases: phases, writes, reservationSafety: safety, redis: 'not-available' }, null, 2));
