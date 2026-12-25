/**
 * Performance audit benchmark harness.
 *
 * Runs every important read path in the application against a seeded benchmark
 * database and reports, per operation:
 *
 *   - database round trips
 *   - total database time
 *   - wall-clock duration
 *   - rows returned (where the result has a meaningful length)
 *
 * Every operation is executed inside `profileOperation()`, so the numbers come
 * from the application's own `src/lib/db-query-profiler.ts` — the same
 * instrumentation production uses — rather than from a stopwatch wrapped around
 * a guess. Caching is disabled for the run (see `vitest.bench.config.mts`).
 *
 *   DATABASE_URL=postgresql://.../bms_perf_audit \
 *     ALLOW_DEV_DB_TESTS=1 npx vitest run --config vitest.bench.config.mts
 *
 * `BENCH_JSON=/path.json` also writes the raw measurements so a baseline and an
 * "after" run can be diffed mechanically.
 *
 * This is a measurement tool, not a test: it asserts nothing. The regression
 * assertions live in `tests/perf/query-budgets.test.ts` and the integration
 * suite, so a benchmark can never "pass" by measuring nothing.
 *
 * The page-level entry points (`loadOrderDetailPage` and friends) call
 * `requirePermission()`, which reads the Next request scope. There is no
 * request scope here, so the session is supplied directly and `next/headers`
 * is stubbed — the queries themselves, which is what is being measured, are
 * untouched.
 */
import { beforeAll, it, vi } from 'vitest';

const sessionState = vi.hoisted(() => ({ user: null as unknown }));

vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined, getAll: () => [], has: () => false }),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('notFound() called');
  },
  redirect: (to: string) => {
    throw new Error(`redirect(${to}) called`);
  },
}));
vi.mock('@/lib/auth/session', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/lib/auth/session')>();
  return {
    ...original,
    getPermittedUser: async () => {
      if (!sessionState.user) throw new Error('benchmark session not set');
      return sessionState.user;
    },
    getSessionUser: async () => sessionState.user,
  };
});

import { prisma } from '../../src/lib/db';
import {
  configureDbQueryProfiler,
  getRequestProfileSnapshot,
  profileOperation,
  stopDbQueryProfiler,
} from '../../src/lib/db-query-profiler';
import { ALL_PERMISSION_KEYS, type PermissionKey } from '../../src/lib/permissions';
import type { SessionUser } from '../../src/lib/auth/session';

import { getOverviewOrderStats } from '../../src/features/orders/application/queries/overview-stats';
import { getCustomerOrderSummaries, listOrders, listOrdersForCards, orderStatusCountsFor, prepareOrderListScope } from '../../src/features/orders/application/queries/order-list';
import { loadOrderDetailPage } from '../../src/features/orders/application/queries/order-detail-page';
import { getOrderDetail } from '../../src/features/orders/application/queries/order-detail';
import { hydrateOrderCartItems, listOrderPickerProducts, orderPickerProduct, pickerAvailability } from '../../src/features/orders/application/queries/picker';
import { conversationMessages, inboxConversations, inboxFilterOptions } from '../../src/features/communications/application/queries/conversations';
import { searchGlobalExact } from '../../src/features/search/application/queries/search';
import { getInventoryOverview, getInventorySummary } from '../../src/features/inventory/application/queries/stock-list';
import { getProductStockVisibility, getStockStoreBreakdown, getStockVisibilityPage } from '../../src/features/stock/application/queries/stock-visibility';
import { listCustomers } from '../../src/features/customers/application/queries';
import { getProductCartOptions, listProductGrid } from '../../src/features/catalogue/application/queries/product-grid';
import { getProductOverviewData } from '../../src/features/catalogue/application/queries/product-overview';
import { listPurchases } from '../../src/features/purchases/application/queries/purchase-queries';
import { getAvailabilityForStores } from '../../src/features/inventory/application/movement.service';

type Measurement = {
  group: string;
  label: string;
  queryCount: number;
  queryMs: number;
  durationMs: number;
  rows: number | null;
  error: string | null;
};

const measurements: Measurement[] = [];
let admin: SessionUser;
let stores: Array<{ id: string; name: string }>;
let storeId: string;
let sampleOrder: { id: string; code: string; customerPhone: string | null };
let sampleProduct: { id: string; baseSku: string };
let sampleCustomer: { id: string; primaryPhone: string | null };
let sampleConversation: { id: string } | null;
let sampleStockItem: { id: string; sku: string };
let samplePurchase: { id: string } | null;

function countRows(value: unknown): number | null {
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key of ['rows', 'items', 'conversations', 'messages']) {
      if (Array.isArray(record[key])) return (record[key] as unknown[]).length;
    }
    // `GlobalSearchResult` carries BOTH an `orders` and a `products` array, and
    // exactly one of them is populated. Summing them (rather than taking the
    // first array found) is what makes the reported row count honest.
    if (Array.isArray(record.orders) && Array.isArray(record.products)) {
      return (record.orders as unknown[]).length + (record.products as unknown[]).length;
    }
    for (const key of ['products', 'orders']) {
      if (Array.isArray(record[key])) return (record[key] as unknown[]).length;
    }
  }
  return null;
}


/**
 * Returned-data volume for order-list-shaped results: the order rows plus
 * every nested collection row they carry (lines, labels, collections,
 * exchange links, status history, deliveries, refunds). §5I compares this
 * before/after the card projection split — query counts alone miss the
 * history/delivery rows the list page never rendered.
 */
function countOrderListVolume(value: unknown): number | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const orders = (Array.isArray(record.rows) ? record.rows : Array.isArray(record.orders) ? record.orders : []) as Array<Record<string, unknown>>;
  if (orders.length === 0) return 0;
  const nestedKeys = ['lines', 'labels', 'collections', 'exchangeLinks', 'exchangeLinksAsNew', 'statusHistory', 'deliveries', 'refunds'];
  let volume = orders.length;
  for (const order of orders) {
    for (const key of nestedKeys) {
      if (Array.isArray(order[key])) volume += (order[key] as unknown[]).length;
    }
  }
  return volume;
}

/** Run one read path under the profiler and record what it cost. */
async function measure(group: string, label: string, run: () => Promise<unknown>, rows?: (result: unknown) => number | null) {
  const before = getRequestProfileSnapshot(1)[0];
  try {
    const result = await profileOperation(`${group}/${label}`, run);
    const profile = getRequestProfileSnapshot(1)[0];
    if (!profile || profile === before) throw new Error('no profile recorded');
    measurements.push({
      group,
      label,
      queryCount: profile.queryCount,
      queryMs: profile.queryMs,
      durationMs: profile.durationMs,
      rows: rows ? rows(result) : countRows(result),
      error: null,
    });
  } catch (error) {
    measurements.push({
      group,
      label,
      queryCount: -1,
      queryMs: -1,
      durationMs: -1,
      rows: null,
      error: error instanceof Error ? error.message.replace(/\s+/g, ' ').slice(0, 140) : String(error).slice(0, 140),
    });
  }
}

/** A session user holding every permission in every active store. */
async function buildAdminSession(): Promise<SessionUser> {
  const user = await prisma.user.findFirst({ where: { email: 'admin@bms.local' } });
  if (!user) throw new Error('No admin@bms.local user; run the development seed first');
  const activeStores = await prisma.store.findMany({ where: { isActive: true }, select: { id: true }, orderBy: { code: 'asc' } });
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    username: user.username,
    phone: user.phone ?? null,
    image: user.image ?? null,
    isSuperAdmin: true,
    globalRoleId: user.globalRoleId ?? null,
    globalRoleName: 'Super Administrator',
    globalPermissions: new Set(ALL_PERMISSION_KEYS as PermissionKey[]),
    storeRoles: activeStores.map((store) => ({
      storeId: store.id,
      roleId: 'benchmark-role',
      roleName: 'Benchmark',
      permissions: new Set(ALL_PERMISSION_KEYS as PermissionKey[]),
    })),
    activeStoreId: activeStores[0]?.id ?? null,
    mustChangePassword: false,
    themePreference: null,
  } as unknown as SessionUser;
}

beforeAll(async () => {
  // The profiler's periodic summary timer is noise in a benchmark run.
  stopDbQueryProfiler();
  configureDbQueryProfiler({ slowQueryMs: 100_000, slowRequestMs: 1_000_000 });

  admin = await buildAdminSession();
  sessionState.user = admin;
  stores = await prisma.store.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { code: 'asc' } });
  storeId = stores[0]!.id;

  // Prefer an order that actually has a customer phone and several lines, so
  // the search and detail measurements exercise real data rather than an empty
  // result set.
  const order =
    (await prisma.order.findFirst({
      where: { storeId, customerPhone: { not: null } },
      orderBy: { orderDate: 'desc' },
      select: { id: true, code: true, customerPhone: true },
    })) ??
    (await prisma.order.findFirst({ where: { storeId }, orderBy: { orderDate: 'desc' }, select: { id: true, code: true, customerPhone: true } }));
  if (!order) throw new Error('No orders in the benchmark database; run scripts/audit/seed-benchmark-volume.mjs first');
  sampleOrder = order;
  const product = await prisma.product.findFirst({ where: { status: 'ACTIVE' }, orderBy: { id: 'asc' }, select: { id: true, baseSku: true } });
  if (!product) throw new Error('No products in the benchmark database');
  sampleProduct = product;
  sampleCustomer = (await prisma.customer.findFirst({ orderBy: { code: 'asc' }, select: { id: true, primaryPhone: true } }))!;
  // Pick the conversation with the most real (non-system) messages, so message
  // pagination and incremental polling are measured against a populated thread.
  const busiest = await prisma.communicationMessage.groupBy({
    by: ['conversationId'],
    where: { isSystemReference: false },
    _count: { conversationId: true },
    orderBy: { _count: { conversationId: 'desc' } },
    take: 1,
  });
  sampleConversation = busiest[0]
    ? { id: busiest[0].conversationId }
    : await prisma.communicationConversation.findFirst({ orderBy: { lastMessageAt: 'desc' }, select: { id: true } });
  // Must belong to an ACTIVE, non-archived product: inventory surfaces (and
  // therefore exact-SKU search) deliberately exclude inactive products, so
  // picking one of those would benchmark an empty result set.
  sampleStockItem = (await prisma.stockItem.findFirst({
    where: { isActive: true, product: { status: 'ACTIVE', archivedAt: null } },
    orderBy: { sku: 'asc' },
    select: { id: true, sku: true },
  }))!;
  samplePurchase = await prisma.purchase.findFirst({ select: { id: true } });
}, 120_000);

it('measures every audited read path', async () => {
  const storeIds = stores.map((store) => store.id);
  const storeScope = { storeId: null, storeIds, stores, storeTotalLabel: 'All stores' };

  /* ------------------------------------------------------------- overview */
  await measure('overview', 'order stats', () => getOverviewOrderStats(storeIds));

  /* ----------------------------------------------------------- orders list */
  const orderScope = await prepareOrderListScope({ storeId, storeIds } as never);
  await measure('orders', 'list page 1 (full projection)', () => listOrders({ storeId, storeIds, page: 1, pageSize: 25 } as never), countOrderListVolume);
  await measure('orders', 'list page 50 (deep, full)', () => listOrders({ storeId, storeIds, page: 50, pageSize: 25 } as never), countOrderListVolume);
  await measure('orders', 'list status filter (full)', () => listOrders({ storeId, storeIds, status: 'PENDING', page: 1, pageSize: 25 } as never), countOrderListVolume);
  // §5I card projection: what the dashboard orders page actually renders.
  await measure('orders', 'list page 1 (card projection)', () => listOrdersForCards({ storeId, storeIds, page: 1, pageSize: 25 } as never), countOrderListVolume);
  await measure('orders', 'list page 50 (deep, card)', () => listOrdersForCards({ storeId, storeIds, page: 50, pageSize: 25 } as never), countOrderListVolume);
  await measure('orders', 'list status filter (card)', () => listOrdersForCards({ storeId, storeIds, status: 'PENDING', page: 1, pageSize: 25 } as never), countOrderListVolume);
  await measure('orders', 'status counts', () => orderStatusCountsFor({ storeId, storeIds } as never, orderScope));
  await measure('orders', 'customer order summaries', () => getCustomerOrderSummaries(sampleCustomer.id, 25));

  /* ---------------------------------------------------------- order detail */
  await measure('order-detail', 'full page load', () => loadOrderDetailPage(sampleOrder.id));
  await measure('order-detail', 'core order aggregate', () => getOrderDetail(sampleOrder.id));

  /* ----------------------------------------- order detail cost breakdown */
  // The page-level figure above is the sum of several independent reads.
  // Measuring each separately is what makes the audit actionable.
  await measure('od-breakdown', 'getOrderTitle (metadata)', async () => {
    const { getOrderTitle } = await import('../../src/features/orders/application/queries/order-detail');
    return getOrderTitle(sampleOrder.id);
  });
  await measure('od-breakdown', 'getReturnContext', async () => {
    const { getReturnContext } = await import('../../src/features/returns/application/queries/return-context');
    return getReturnContext(sampleOrder.id, admin);
  });
  await measure('od-breakdown', 'catalogue options', async () => {
    const { getCatalogueOptions } = await import('../../src/features/catalogue/application/queries');
    return getCatalogueOptions();
  });
  await measure('od-breakdown', 'courier configuration', async () => {
    const { courierConfigurationSummary } = await import('../../src/integrations/courier');
    return courierConfigurationSummary();
  });
  await measure('od-breakdown', 'order delivery log keys', async () =>
    prisma.orderDeliveryLog.findMany({ where: { orderId: sampleOrder.id, courierEventId: { not: null } }, select: { event: true, createdAt: true } }), countRows);
  await measure('od-breakdown', 'order communication history', async () => {
    const { orderCommunicationHistory } = await import('../../src/features/communications/application/queries/communication-history');
    return orderCommunicationHistory(admin, sampleOrder.id);
  });
  await measure('od-breakdown', 'order communication probe', async () => {
    const { orderHasCommunicationHistory } = await import('../../src/features/communications/application/queries/communication-history');
    return orderHasCommunicationHistory(admin, sampleOrder.id);
  });

  /* --------------------------------------------------- conversations inbox */
  await measure('inbox', 'filter options', () => inboxFilterOptions(admin));
  await measure('inbox', 'conversations page 1', () => inboxConversations(admin, { page: 1, pageSize: 25 } as never));
  await measure('inbox', 'conversations page 5', () => inboxConversations(admin, { page: 5, pageSize: 25 } as never));
  await measure('inbox', 'conversations unread only', () => inboxConversations(admin, { page: 1, pageSize: 25, unreadOnly: true } as never));
  if (sampleConversation) {
    await measure('inbox', 'messages first page', () => conversationMessages(admin, sampleConversation!.id, { limit: 30 }));
    await measure('inbox', 'messages incremental poll', () =>
      conversationMessages(admin, sampleConversation!.id, { limit: 30, since: new Date(Date.now() - 120_000).toISOString() }));
  }

  /* ---------------------------------------------------------- global search */
  await measure('search', 'by exact phone', () =>
    searchGlobalExact({ query: sampleOrder.customerPhone!, storeScope, canReadOrders: true, canReadProducts: true }), countOrderListVolume);
  await measure('search', 'by order code', () =>
    searchGlobalExact({ query: sampleOrder.code, storeScope, canReadOrders: true, canReadProducts: true }), countOrderListVolume);
  await measure('search', 'by exact sku', () =>
    searchGlobalExact({ query: sampleStockItem.sku, storeScope, canReadOrders: true, canReadProducts: true }));

  /* ---------------------------------------------------------- product list */
  await measure('catalogue', 'product grid page 1', () => listProductGrid({ page: 1, pageSize: 24 } as never));
  await measure('catalogue', 'product grid page 20', () => listProductGrid({ page: 20, pageSize: 24 } as never));
  await measure('catalogue', 'product grid search', () => listProductGrid({ page: 1, pageSize: 24, q: 'Bench' } as never));
  await measure('catalogue', 'product cart options', () => getProductCartOptions(sampleProduct.id));
  await measure('catalogue', 'product overview (detail)', () => getProductOverviewData(admin, sampleProduct.id));
  await measure('catalogue', 'product stock visibility', () => getProductStockVisibility(admin, sampleProduct.id));

  /* ------------------------------------------------------ order product picker */
  await measure('picker', 'picker list page 1', () => listOrderPickerProducts({ storeId, search: '', page: 1 } as never));
  await measure('picker', 'picker search', () => listOrderPickerProducts({ storeId, search: 'Bench', page: 1 } as never));
  await measure('picker', 'picker expand product', () => orderPickerProduct(sampleProduct.id));
  // Purchase picker (§10 #11): collapsed list, expansion detail, batch confirm.
  const { listPurchasePickerProducts, purchasePickerProduct, purchasePickerProducts } = await import(
    '../../src/features/purchases/application/queries/picker'
  );
  await measure('picker', 'purchase picker list page 1', () => listPurchasePickerProducts({ page: 1 }), countRows);
  await measure('picker', 'purchase picker search', () => listPurchasePickerProducts({ q: 'Bench', page: 1 }), countRows);
  await measure('picker', 'purchase picker expand product', () => purchasePickerProduct(sampleProduct.id, { includeCost: true }));
  await measure('picker', 'purchase picker batch confirm (3)', () =>
    purchasePickerProducts([sampleProduct.id, sampleProduct.id, sampleProduct.id], { includeCost: true }),
  );
  await measure('picker', 'picker availability', () => pickerAvailability(admin, [sampleStockItem.id], storeId));
  await measure('picker', 'cart hydration (20 items)', async () => {
    const items = await prisma.stockItem.findMany({ where: { isActive: true }, take: 20, select: { id: true } });
    return hydrateOrderCartItems(items.map((item) => item.id));
  });
  await measure('picker', 'batched availability 3 stores', () =>
    getAvailabilityForStores(storeIds, [sampleStockItem.id]));

  /* --------------------------------------------------------------- stock */
  await measure('stock', 'stock visibility page 1', () => getStockVisibilityPage(admin, { page: 1, pageSize: 25, q: '' } as never));
  await measure('stock', 'stock visibility search', () => getStockVisibilityPage(admin, { page: 1, pageSize: 25, q: 'Bench' } as never));
  await measure('stock', 'store breakdown', () => getStockStoreBreakdown(admin, { stockItemId: sampleStockItem.id, title: 'x' } as never));

  /* ------------------------------------------------------------ inventory */
  await measure('inventory', 'overview page 1 (no filter)', () =>
    getInventoryOverview({ storeId: null, stores, page: 1, pageSize: 25, includeValue: true }));
  await measure('inventory', 'overview no value', () =>
    getInventoryOverview({ storeId: null, stores, page: 1, pageSize: 25, includeValue: false }));
  await measure('inventory', 'overview status filter LOW', () =>
    getInventoryOverview({ storeId: null, stores, page: 1, pageSize: 25, includeValue: true, stockStatus: 'LOW' }));
  await measure('inventory', 'overview status filter OUT', () =>
    getInventoryOverview({ storeId: null, stores, page: 1, pageSize: 25, includeValue: true, stockStatus: 'OUT' }));
  await measure('inventory', 'summary with value', () => getInventorySummary(stores, true));
  await measure('inventory', 'summary no value', () => getInventorySummary(stores, false));

  /* -------------------------------------------------------------- customers */
  await measure('customers', 'list page 1', () => listCustomers({ page: 1, pageSize: 25 }));
  await measure('customers', 'list search', () => listCustomers({ page: 1, pageSize: 25, q: 'Bench' }));
  await measure('customers', 'list activity filter', () => listCustomers({ page: 1, pageSize: 25, activity: 'ACTIVE_30' }));

  /* ------------------------------------------------------------------ reports */
  // §10 requires reports "with different filter requirements". `sales-by-date`
  // declares NO filters; `stock-on-hand` declares category + stockStatus.
  const range = { from: new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10), to: new Date().toISOString().slice(0, 10), preset: 'last30' as const };
  const reportFilters = { storeIds: null } as never;
  await measure('reports', 'filter options (no filters)', async () => {
    const { filterOptions } = await import('../../src/features/reports/application/queries/report-page');
    return filterOptions(null, []);
  });
  await measure('reports', 'filter options (all)', async () => {
    const { filterOptions } = await import('../../src/features/reports/application/queries/report-page');
    return filterOptions(null, null);
  });
  await measure('reports', 'recent exports', async () => {
    const { listRecentExports } = await import('../../src/features/reports/application/queries/report-page');
    return listRecentExports(admin.id);
  }, countRows);
  await measure('reports', 'sales-by-date', async () => {
    const { runReport } = await import('../../src/features/reports/application/report-engine');
    return runReport(admin, 'sales-by-date', reportFilters, range as never);
  });
  await measure('reports', 'current-stock', async () => {
    const { runReport } = await import('../../src/features/reports/application/report-engine');
    return runReport(admin, 'current-stock', reportFilters, range as never);
  });

  /* --------------------------------------------------------------- purchases */
  await measure('purchases', 'list page 1', () => listPurchases({ page: 1, pageSize: 25 } as never));
  if (samplePurchase) {
    await measure('purchases', 'detail', async () => {
      const { getPurchaseDetail } = await import('../../src/features/purchases/application/queries/purchase-queries');
      return getPurchaseDetail(samplePurchase!.id, admin);
    });
  }

  await printReport(process.env.BENCH_LABEL ?? 'run');
  await prisma.$disconnect();
}, 600_000);

async function printReport(runLabel: string) {
  const pad = (value: string, width: number) => value.padEnd(width).slice(0, width);
  const out: string[] = [];
  const say = (line = '') => {
    out.push(line);
    console.log(line);
  };
  say(`\n=== Performance benchmark: ${runLabel} ===`);
  say(`Database: ${(process.env.DATABASE_URL ?? '').replace(/:[^:@]*@/, ':***@')}`);
  say(`Caching disabled: REDIS_URL=${process.env.REDIS_URL || '(unset)'} DB_QUERY_CACHE_ENABLED=${process.env.DB_QUERY_CACHE_ENABLED || '(unset)'}`);
  say();
  say(`${pad('GROUP', 15)}${pad('OPERATION', 36)}${'QUERIES'.padStart(8)}${'DB ms'.padStart(10)}${'TOTAL ms'.padStart(10)}${'ROWS'.padStart(7)}`);
  say('-'.repeat(86));
  let totalQueries = 0;
  let totalDbMs = 0;
  for (const m of measurements) {
    if (m.error) {
      say(`${pad(m.group, 15)}${pad(m.label, 36)}   ERROR: ${m.error}`);
      continue;
    }
    totalQueries += m.queryCount;
    totalDbMs += m.queryMs;
    say(`${pad(m.group, 15)}${pad(m.label, 36)}${String(m.queryCount).padStart(8)}${m.queryMs.toFixed(1).padStart(10)}${m.durationMs.toFixed(1).padStart(10)}${String(m.rows ?? '-').padStart(7)}`);
  }
  say('-'.repeat(86));
  say(`${pad('TOTAL', 51)}${String(totalQueries).padStart(8)}${totalDbMs.toFixed(1).padStart(10)}`);

  const failures = measurements.filter((m) => m.error);
  if (failures.length) {
    say(`\n${failures.length} operation(s) could not be measured:`);
    failures.forEach((f) => say(`  - ${f.group}/${f.label}: ${f.error}`));
  }
  if (process.env.BENCH_JSON) {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(process.env.BENCH_JSON, JSON.stringify(measurements, null, 2));
    say(`\nWrote ${process.env.BENCH_JSON}`);
  }
}
