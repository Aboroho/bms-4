#!/usr/bin/env node
/**
 * Deterministic benchmark volume for the performance audit.
 *
 * The checked-in `scripts/perf/seed-volume.mjs` no longer matches the current
 * schema (CourierPayment.storeId became required, and it seeds no
 * communications data at all), so this script builds a larger, more
 * representative dataset that covers every area the audit has to measure:
 * orders and their lines/history/collections/refunds, inventory balances and
 * movements, customers, purchases, and communication conversations with
 * messages and per-user read cursors.
 *
 * Row content is derived from the row index, so the same scale always produces
 * the same dataset and before/after measurements are comparable.
 *
 *   BENCH_DATABASE_URL=postgresql://... node scripts/audit/seed-benchmark-volume.mjs [scale]
 *
 * Scales: small (default), medium, large.
 *
 * This script only ever touches a disposable local database whose name contains
 * "test" or "perf" — see scripts/perf/guard.mjs.
 */
import pg from 'pg';
import { assertDisposableDatabase } from '../perf/guard.mjs';

const SCALES = {
  small: { orders: 1_500, customers: 300, products: 120, movements: 8_000, conversations: 150, messagesPerConversation: 24, activity: 6_000 },
  medium: { orders: 6_000, customers: 1_200, products: 400, movements: 40_000, conversations: 600, messagesPerConversation: 40, activity: 25_000 },
  large: { orders: 20_000, customers: 4_000, products: 1_200, movements: 150_000, conversations: 2_000, messagesPerConversation: 60, activity: 80_000 },
};

const scaleName = process.argv[2] ?? 'small';
if (!(scaleName in SCALES)) {
  console.error(`Unknown scale "${scaleName}". Use ${Object.keys(SCALES).join(', ')}.`);
  process.exit(1);
}
const scale = SCALES[scaleName];
const { dbName, host } = assertDisposableDatabase(process.env.BENCH_DATABASE_URL, 'BENCH_DATABASE_URL');
console.log(`Seeding "${scaleName}" benchmark volume into ${dbName} on ${host}`);

const client = new pg.Client({ connectionString: process.env.BENCH_DATABASE_URL });
await client.connect();

const startedAt = Date.now();
const day = 24 * 60 * 60 * 1000;
const hour = 60 * 60 * 1000;
const id = (prefix, index) => `${prefix}${String(index).padStart(8, '0')}`;

const CHANNELS = ['FACEBOOK', 'IN_STORE', 'WEBSITE', 'OTHER'];
const ORDER_STATUSES = ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'PACKAGED', 'DISPATCHED', 'DELIVERED', 'RETURNED', 'CANCELLED'];
const LINE_STATUSES = ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'PACKAGED', 'DISPATCHED', 'DELIVERED', 'RETURNED', 'CANCELLED'];
const COURIER_STATUSES = ['NOT_BOOKED', 'BOOKED', 'IN_TRANSIT', 'DELIVERED', 'RETURNED'];
const SETTLEMENT_STATUSES = ['NOT_APPLICABLE', 'UNSETTLED', 'IN_PAYMENT', 'SETTLED'];

/** Multi-row INSERT in bounded chunks; keeps the statement parameter count sane. */
async function bulk(table, columns, rows, suffix = '') {
  if (rows.length === 0) return;
  // Fail loudly and precisely on a column/arity mismatch rather than letting
  // PostgreSQL report an opaque parse error thousands of rows in.
  const width = columns.length;
  const bad = rows.findIndex((row) => row.length !== width);
  if (bad !== -1) throw new Error(`${table}: row ${bad} has ${rows[bad].length} values but ${width} columns (${columns.join(', ')})`);
  const known = await client.query('SELECT column_name FROM information_schema.columns WHERE table_name = $1', [table]);
  const knownNames = new Set(known.rows.map((r) => r.column_name));
  const unknown = columns.filter((c) => !knownNames.has(c));
  if (unknown.length) throw new Error(`${table}: unknown column(s) ${unknown.join(', ')}`);
  const required = await client.query(
    `SELECT column_name FROM information_schema.columns
      WHERE table_name = $1 AND is_nullable = 'NO' AND column_default IS NULL AND column_name <> 'id'`,
    [table],
  );
  const missing = required.rows.map((r) => r.column_name).filter((c) => !columns.includes(c));
  if (missing.length) throw new Error(`${table}: missing required column(s) ${missing.join(', ')}`);

  const chunk = Math.max(1, Math.floor(60_000 / Math.max(1, columns.length)));
  for (let start = 0; start < rows.length; start += chunk) {
    const slice = rows.slice(start, start + chunk);
    const params = [];
    const tuples = slice.map((row) => `(${row.map((value) => `$${params.push(value)}`).join(',')})`);
    try {
      await client.query(
        `INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(',')}) VALUES ${tuples.join(',')} ${suffix}`,
        params,
      );
    } catch (error) {
      throw new Error(`${table} insert failed at row ${start}: ${error.message}`);
    }
  }
}

const stores = (await client.query('SELECT id, code FROM "Store" WHERE "isActive" = true ORDER BY code')).rows;
if (stores.length === 0) throw new Error('No active store found; run the development seed first');
const stockItems = (await client.query('SELECT id, sku, title, "sellingPrice", "listPrice" FROM "StockItem" WHERE "isActive" = true ORDER BY id LIMIT 400')).rows;
if (stockItems.length === 0) throw new Error('No stock items found; run the development seed first');
const categories = (await client.query('SELECT id FROM "Category" ORDER BY id LIMIT 10')).rows;
const brands = (await client.query('SELECT id FROM "Brand" ORDER BY id LIMIT 5')).rows;
const adminUser = (await client.query(`SELECT id, name FROM "User" WHERE email = 'admin@bms.local'`)).rows[0];
if (!adminUser) throw new Error('No admin@bms.local user; run the development seed first');
const users = (await client.query('SELECT id, name FROM "User" ORDER BY id LIMIT 6')).rows;

console.log(`Base: ${stores.length} stores, ${stockItems.length} stock items, ${users.length} staff users`);

await client.query('BEGIN');

/* ------------------------------------------------------------------ customers */
const customerRows = [];
for (let c = 0; c < scale.customers; c += 1) {
  // One phone in seven is shared between two customers, so the shared-phone
  // aggregation has real work to do without the customers ever being merged.
  const phoneIndex = c % 7 === 0 ? c - 1 : c;
  customerRows.push([
    id('bcust_', c),
    `BC-${String(c).padStart(6, '0')}`,
    `Bench Customer ${c}`,
    `019${String(10_000_000 + phoneIndex).slice(0, 8)}`,
    c % 11 === 0 ? 'INACTIVE' : 'ACTIVE',
    new Date(startedAt - (c % 200) * day),
    new Date(startedAt - (c % 200) * day),
  ]);
}
await bulk('Customer', ['id', 'code', 'name', 'primaryPhone', 'status', 'createdAt', 'updatedAt'], customerRows);

/* ------------------------------------------------------------------ catalogue */
const productRows = [];
const stockRows = [];
const variantRows = [];
let stockIndex = 0;
for (let p = 0; p < scale.products; p += 1) {
  const productId = id('bprod_', p);
  const price = String(400 + (p % 40) * 50);
  productRows.push([
    productId, `Bench Product ${String(p).padStart(5, '0')}`, `bench-product-${p}`, `BENCH-${p}`,
    'VARIANT', categories[p % categories.length].id, brands.length ? brands[p % brands.length].id : null,
    p % 13 === 0 ? 'INACTIVE' : p % 29 === 0 ? 'ARCHIVED' : 'ACTIVE', p % 9 === 0, price,
    new Date(startedAt - (p % 300) * day), new Date(startedAt - (p % 300) * day),
  ]);
  // Two variants per product so variant resolution and worst-variant stock
  // classification have realistic fan-out.
  for (let v = 0; v < 2; v += 1) {
    const stockId = id('bstock_', stockIndex);
    const variantId = id('bvar_', stockIndex);
    const sku = `BENCH-SKU-${p}-${v}`;
    const variantPrice = String(400 + (p % 40) * 50 + v * 25);
    // The variant <-> stockItem foreign key lives on StockItem.variantId, so the
    // variant is inserted first and the stock item points back at it.
    stockRows.push([stockId, sku, productId, `Bench Product ${p}`, variantPrice, variantPrice, v === 1 || p % 17 !== 0, new Date(), variantId]);
    variantRows.push([variantId, productId, sku, `Size ${v === 0 ? 'M' : 'L'}`, variantPrice, v === 1 || p % 17 !== 0, v, new Date()]);
    stockIndex += 1;
  }
}
await bulk('Product', ['id', 'title', 'slug', 'baseSku', 'productType', 'categoryId', 'brandId', 'status', 'isFeatured', 'sellingPrice', 'createdAt', 'updatedAt'], productRows);
await bulk('ProductVariant', ['id', 'productId', 'sku', 'label', 'sellingPrice', 'isActive', 'position', 'updatedAt'], variantRows);
await bulk('StockItem', ['id', 'sku', 'productId', 'title', 'listPrice', 'sellingPrice', 'isActive', 'updatedAt', 'variantId'], stockRows);

const allStock = [
  ...stockItems.map((s) => ({ id: s.id, sku: s.sku, title: s.title, price: Number(s.sellingPrice) })),
  ...stockRows.map((s) => ({ id: s[0], sku: s[1], title: s[3], price: Number(s[5]) })),
];

/* ------------------------------------------------------------------ inventory */
const balanceRows = [];
for (let s = 0; s < allStock.length; s += 1) {
  const item = allStock[s];
  for (const store of stores) {
    balanceRows.push([id('bbal_', balanceRows.length), item.id, 2 + (s % 30), 'AVAILABLE', store.id, new Date()]);
    balanceRows.push([id('bbal_', balanceRows.length), item.id, s % 5, 'BOOKED', store.id, new Date()]);
    if (s % 6 === 0) balanceRows.push([id('bbal_', balanceRows.length), item.id, s % 3, 'INCOMING_TRANSIT', store.id, new Date()]);
    if (s % 9 === 0) balanceRows.push([id('bbal_', balanceRows.length), item.id, 1, 'DAMAGED', store.id, new Date()]);
  }
}
await bulk(
  'InventoryBalance',
  ['id', 'stockItemId', 'quantity', 'bucket', 'storeId', 'updatedAt'],
  balanceRows,
  'ON CONFLICT ("stockItemId", "bucket", "storeId") DO UPDATE SET "quantity" = EXCLUDED."quantity"',
);

/* ------------------------------------------------------------------ orders */
const orderRows = [];
const collectableRows = [];
const lineRows = [];
const statusHistoryRows = [];
const collectionRows = [];
const chargeRows = [];
let lineIndex = 0;

for (let o = 0; o < scale.orders; o += 1) {
  const status = ORDER_STATUSES[o % ORDER_STATUSES.length];
  const store = stores[o % stores.length];
  const customer = customerRows[o % customerRows.length];
  const orderDate = new Date(startedAt - (o % 180) * day - (o % 24) * hour);
  const courierStatus = status === 'DELIVERED' ? 'DELIVERED' : status === 'DISPATCHED' ? 'IN_TRANSIT' : COURIER_STATUSES[o % 3];
  const settlementStatus = status === 'DELIVERED' || status === 'DISPATCHED' ? SETTLEMENT_STATUSES[1 + (o % 2)] : 'NOT_APPLICABLE';
  const orderId = id('border_', o);

  const lineCount = 1 + (o % 3);
  let gross = 0;
  for (let l = 0; l < lineCount; l += 1) {
    const item = allStock[(o * 3 + l) % allStock.length];
    const quantity = 1 + ((o + l) % 3);
    const lineTotal = item.price * quantity;
    gross += lineTotal;
    const lineStatus = LINE_STATUSES[ORDER_STATUSES.indexOf(status)];
    lineRows.push([
      id('bline_', lineIndex), orderId, item.id, l, item.title, 'VARIANT', item.sku,
      String(item.price), '0', String(lineTotal), quantity, lineStatus, String(item.price), String(item.price),
      new Date(startedAt - (o % 60) * day), new Date(startedAt - (o % 30) * day),
    ]);
    lineIndex += 1;
  }
  const deliveryCharge = 60 + (o % 5) * 20;
  orderRows.push([
    orderId, `BENCH-${String(o).padStart(7, '0')}`, store.id, orderDate, status, CHANNELS[o % CHANNELS.length],
    customer[0], customer[2], customer[3], String(gross), '0.00', String(deliveryCharge),
    courierStatus, settlementStatus, 'Bench Road', 'Bogura', 'Sadar',
    adminUser.id, adminUser.name,
    new Date(startedAt - (o % 180) * day), new Date(startedAt - (o % 30) * day),
  ]);
  collectableRows.push([id('bcol_', o), orderId, String(gross + deliveryCharge), new Date(), new Date()]);

  // Status history: several transitions per order — this is the "large
  // historical list" the order detail page must not load up front.
  const transitions = 1 + (o % 5);
  for (let h = 0; h < transitions; h += 1) {
    statusHistoryRows.push([
      id('bhist_', statusHistoryRows.length), orderId,
      ORDER_STATUSES[(o + h) % ORDER_STATUSES.length],
      ORDER_STATUSES[(o + h + 1) % ORDER_STATUSES.length],
      'ORDER', adminUser.id, adminUser.name, false, new Date(startedAt - (o % 180) * day + h * hour),
    ]);
  }
  // Collections and charges for the financial tab.
  if (o % 2 === 0) {
    collectionRows.push([
      id('bcollect_', o), orderId, String(Math.round((gross + deliveryCharge) / 2)),
      'MANUAL', o % 4 === 0 ? 'BKASH' : 'CASH', new Date(startedAt - (o % 30) * day),
      adminUser.id, adminUser.name, new Date(),
    ]);
  }
  if (o % 3 === 0) {
    chargeRows.push([id('bcharge_', o), orderId, String(deliveryCharge), 'COURIER_DELIVERY', 'MANUAL', new Date(startedAt - (o % 30) * day), adminUser.id, adminUser.name, new Date()]);
  }
}
await bulk('Order', ['id', 'code', 'storeId', 'orderDate', 'status', 'channel', 'customerId', 'customerName', 'customerPhone', 'grossAmount', 'orderDiscountAmount', 'deliveryCharge', 'courierStatus', 'settlementStatus', 'deliveryAddress', 'deliveryDistrict', 'deliveryUpazila', 'createdById', 'createdByName', 'createdAt', 'updatedAt'], orderRows);
await bulk('OrderCollectable', ['id', 'orderId', 'amount', 'computedAt', 'updatedAt'], collectableRows);
await bulk('OrderLine', ['id', 'orderId', 'stockItemId', 'position', 'productTitle', 'productType', 'sku', 'listPrice', 'lineDiscount', 'lineTotal', 'quantity', 'status', 'unitPrice', 'productCostSnapshot', 'createdAt', 'updatedAt'], lineRows);
await bulk('OrderStatusHistory', ['id', 'orderId', 'fromStatus', 'toStatus', 'scope', 'actorId', 'actorName', 'isSystem', 'createdAt'], statusHistoryRows);
await bulk('OrderCollection', ['id', 'orderId', 'amount', 'source', 'paymentMethod', 'collectedAt', 'recordedById', 'recordedByName', 'updatedAt'], collectionRows);
await bulk('OrderCharge', ['id', 'orderId', 'amount', 'chargeType', 'source', 'chargedAt', 'recordedById', 'recordedByName', 'updatedAt'], chargeRows);

/* ------------------------------------------------------------------ movements */
const movementRows = [];
const lineForMovement = lineRows;
for (let m = 0; m < scale.movements; m += 1) {
  const line = lineForMovement[m % lineForMovement.length];
  const item = allStock[m % allStock.length];
  const storeId = stores[m % stores.length].id;
  movementRows.push([
    id('bmov_', m), item.id,
    m % 2 === 0 ? 'INCOMING_TRANSIT' : 'AVAILABLE', m % 2 === 0 ? 'AVAILABLE' : 'BOOKED',
    storeId, storeId,
    1 + (m % 3), 'ORDER_STATUS', 'ORDER', line[0], line[6], line[0], id('bop_', m),
    adminUser.id, adminUser.name, false,
    new Date(startedAt - (m % 240) * day - (m % 24) * hour),
  ]);
}
await bulk('InventoryMovement', ['id', 'stockItemId', 'sourceBucket', 'destinationBucket', 'sourceStoreId', 'destinationStoreId', 'quantity', 'movementType', 'referenceType', 'referenceId', 'referenceNumber', 'orderLineId', 'operationId', 'actorId', 'actorName', 'isSystem', 'createdAt'], movementRows);

/* -------------------------------------------------------------- activity log */
const ACTIVITY_MODULES = ['orders', 'products', 'inventory', 'customers', 'payments', 'purchases'];
const activityRows = [];
for (let a = 0; a < scale.activity; a += 1) {
  const orderId = orderRows[a % orderRows.length][0];
  activityRows.push([
    id('bact_', a), ACTIVITY_MODULES[a % ACTIVITY_MODULES.length],
    a % 3 === 0 ? 'ORDER_CREATED' : a % 3 === 1 ? 'ORDER_UPDATED' : 'STOCK_MOVED',
    'Order', orderId, `BENCH-${String(a % orderRows.length).padStart(7, '0')}`,
    adminUser.id, adminUser.name, false, stores[a % stores.length].id,
    new Date(startedAt - (a % 365) * day - (a % 24) * hour),
  ]);
}
await bulk('ActivityLog', ['id', 'module', 'action', 'entityType', 'entityId', 'entityRef', 'actorId', 'actorName', 'isSystem', 'storeId', 'createdAt'], activityRows);

/* ------------------------------------------------------------ communications */
// One communication account per store, then conversations, messages and a read
// cursor for each staff user, so unread aggregation is exercised realistically.
const accountRows = [];
const identityRows = [];
const conversationRows = [];
const messageRows = [];
const readStateRows = [];

for (let s = 0; s < stores.length; s += 1) {
  accountRows.push([id('bacc_', s), stores[s].id, 'MESSENGER', `page-${s}-${dbName}`, `Bench Page ${s}`, 'CONNECTED', new Date(), new Date()]);
}
await bulk('CommunicationAccount', ['id', 'storeId', 'platform', 'externalAccountId', 'displayName', 'connectionStatus', 'createdAt', 'updatedAt'], accountRows);

for (let c = 0; c < scale.conversations; c += 1) {
  const store = stores[c % stores.length];
  const accountId = id('bacc_', c % stores.length);
  const identityId = id('bident_', c);
  const conversationId = id('bconv_', c);
  const messageCount = 1 + (c % scale.messagesPerConversation);
  const lastMessageAt = new Date(startedAt - (c % 90) * day - (c % 24) * hour);

  identityRows.push([identityId, accountId, `psid-${c}-${dbName}`, c % 2 === 0 ? customerRows[c % customerRows.length][0] : null, `Bench Customer ${c}`, new Date(), new Date()]);
  conversationRows.push([
    conversationId, accountId, identityId, c % 3 === 0 ? id('border_', c % orderRows.length) : null,
    lastMessageAt, `Bench message preview ${c}`, lastMessageAt, `conv-${c}-${dbName}`,
    new Date(startedAt - (c % 120) * day), new Date(startedAt - (c % 90) * day),
  ]);

  for (let m = 0; m < messageCount; m += 1) {
    const sentAt = new Date(lastMessageAt.getTime() - (messageCount - m) * 60_000);
    // Alternate inbound/outbound so "unread = inbound after lastReadAt" has real
    // filtering to do, and mark every 9th message as a system reference so the
    // non-system-reference filter is exercised too.
    const inbound = (c + m) % 3 !== 0;
    const system = m % 9 === 0;
    messageRows.push([
      id('bmsg_', messageRows.length), conversationId, `mid-${c}-${m}-${dbName}`,
      inbound ? 'INBOUND' : 'OUTBOUND', inbound ? `psid-${c}-${dbName}` : `page-${c % stores.length}-${dbName}`,
      inbound ? `page-${c % stores.length}-${dbName}` : `psid-${c}-${dbName}`,
      system ? 'system' : 'text',
      system ? `orderid:BENCH-${String(c).padStart(7, '0')}` : `Bench message body ${c}-${m}`,
      sentAt, system, system ? id('border_', c % orderRows.length) : null,
      inbound ? 'RECEIVED' : 'SENT', new Date(), new Date(),
    ]);
  }

  // A read cursor for each staff user, at a deterministic point in the thread,
  // so unread counts differ per user as they do in production.
  for (let u = 0; u < users.length; u += 1) {
    if ((c + u) % 5 === 0) continue; // some conversations were never opened
    readStateRows.push([
      id('bread_', readStateRows.length), conversationId, users[u].id,
      new Date(lastMessageAt.getTime() - ((c + u) % messageCount) * 60_000),
      new Date(), new Date(),
    ]);
  }
}
await bulk('CommunicationIdentity', ['id', 'accountId', 'externalUserId', 'customerId', 'displayName', 'createdAt', 'updatedAt'], identityRows);
await bulk('CommunicationConversation', ['id', 'accountId', 'identityId', 'orderId', 'lastMessageAt', 'lastMessagePreview', 'lastInboundAt', 'externalConversationId', 'createdAt', 'updatedAt'], conversationRows);
await bulk('CommunicationMessage', ['id', 'conversationId', 'externalMessageId', 'direction', 'senderExternalId', 'recipientExternalId', 'messageType', 'text', 'sentAt', 'isSystemReference', 'orderId', 'status', 'createdAt', 'updatedAt'], messageRows);
await bulk('CommunicationReadState', ['id', 'conversationId', 'userId', 'lastReadAt', 'createdAt', 'updatedAt'], readStateRows);

await client.query('COMMIT');
await client.query('ANALYZE');

const summary = await client.query(`SELECT
  (SELECT count(*) FROM "Store") AS stores,
  (SELECT count(*) FROM "Product") AS products,
  (SELECT count(*) FROM "ProductVariant") AS variants,
  (SELECT count(*) FROM "StockItem") AS stock_items,
  (SELECT count(*) FROM "InventoryBalance") AS balances,
  (SELECT count(*) FROM "InventoryMovement") AS movements,
  (SELECT count(*) FROM "Customer") AS customers,
  (SELECT count(*) FROM "Order") AS orders,
  (SELECT count(*) FROM "OrderLine") AS order_lines,
  (SELECT count(*) FROM "OrderStatusHistory") AS status_history,
  (SELECT count(*) FROM "OrderCollection") AS collections,
  (SELECT count(*) FROM "OrderCharge") AS charges,
  (SELECT count(*) FROM "ActivityLog") AS activity,
  (SELECT count(*) FROM "CommunicationConversation") AS conversations,
  (SELECT count(*) FROM "CommunicationMessage") AS messages,
  (SELECT count(*) FROM "CommunicationReadState") AS read_states`);
console.log('Benchmark volume ready:', summary.rows[0]);
console.log(`Elapsed ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
await client.end();
