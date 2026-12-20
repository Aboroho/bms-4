#!/usr/bin/env node
/**
 * Adds performance volume to a database that already contains the development
 * seed (users, stores, catalogue, opening stock, settings).
 *
 * The browser and load tests must sign in as the seeded administrator and see
 * the seeded stores, so this script never truncates User/Account/Store/
 * UserStore/Product. It only appends synthetic orders, payments, customers and
 * movements that reference the existing catalogue.
 *
 *   PERF_DATABASE_URL=... node scripts/perf/seed-volume.mjs [orders=1500]
 */
import pg from 'pg';
import { assertDisposableDatabase } from './guard.mjs';

const { dbName, host } = assertDisposableDatabase(process.env.PERF_DATABASE_URL);
const orderTarget = Number(process.argv[2] ?? 1500);
if (!Number.isFinite(orderTarget) || orderTarget <= 0) {
  console.error('Order count must be a positive number');
  process.exit(1);
}
console.log(`Adding volume to ${dbName} on ${host}: ${orderTarget} orders`);

const client = new pg.Client({ connectionString: process.env.PERF_DATABASE_URL });
await client.connect();

const startedAt = Date.now();
const day = 24 * 60 * 60 * 1000;
const id = (prefix, index) => `${prefix}${String(index).padStart(8, '0')}`;

const stores = (await client.query('SELECT id, code FROM "Store" WHERE "isActive" = true ORDER BY code')).rows;
if (stores.length === 0) throw new Error('No active store found; run the development seed first');

const stockItems = (await client.query('SELECT id, sku, title, "sellingPrice" FROM "StockItem" WHERE "isActive" = true ORDER BY id LIMIT 400')).rows;
if (stockItems.length === 0) throw new Error('No stock items found; run the development seed first');

const categories = (await client.query('SELECT id FROM "Category" ORDER BY id LIMIT 5')).rows;
const brand = (await client.query('SELECT id FROM "Brand" ORDER BY id LIMIT 1')).rows[0] ?? null;

const CHANNELS = ['FACEBOOK', 'IN_STORE', 'WEBSITE', 'OTHER'];
const ORDER_STATUSES = ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'PACKAGED', 'DISPATCHED', 'DELIVERED', 'RETURNED', 'CANCELLED'];
const LINE_STATUSES = ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'PACKAGED', 'DISPATCHED', 'DELIVERED', 'RETURNED', 'CANCELLED'];

async function bulk(table, columns, rows) {
  const chunk = 400;
  for (let start = 0; start < rows.length; start += chunk) {
    const slice = rows.slice(start, start + chunk);
    const params = [];
    const tuples = slice.map((row) => `(${row.map((value) => `$${params.push(value)}`).join(',')})`);
    await client.query(`INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(',')}) VALUES ${tuples.join(',')}`, params);
  }
}

await client.query('BEGIN');

// Extra customers for the customer list/search screens.
const customerCount = Math.min(600, Math.max(120, Math.round(orderTarget / 4)));
const customerRows = [];
for (let c = 0; c < customerCount; c += 1) {
  customerRows.push([id('perfcust_', c), `PERF-C-${String(c).padStart(6, '0')}`, `Perf Customer ${c}`, `019${String(10000000 + c).slice(0, 8)}`, 'ACTIVE', new Date(startedAt - (c % 200) * day)]);
}
await bulk('Customer', ['id', 'code', 'name', 'primaryPhone', 'status', 'updatedAt'], customerRows);
const customers = (await client.query(`SELECT id FROM "Customer" WHERE code LIKE 'PERF-C-%' ORDER BY id`)).rows;

// A few extra products so catalogue/product/inventory screens have variety.
const productCount = 120;
const productRows = [];
const stockRows = [];
for (let p = 0; p < productCount; p += 1) {
  const productId = id('perfprod_', p);
  const price = String(400 + (p % 40) * 50);
  productRows.push([productId, `Perf Volume Product ${String(p).padStart(4, '0')}`, `perf-volume-${p}`, `PERFV-${p}`, 'VARIANT', categories[p % categories.length].id, brand?.id ?? null, 'ACTIVE', p % 9 === 0, price, new Date(startedAt - (p % 300) * day), new Date()]);
  stockRows.push([id('perfstock_', p), `PERFV-SKU-${p}`, productId, `Perf Volume Product ${p}`, price, price, true, new Date()]);
}
await bulk('Product', ['id', 'title', 'slug', 'baseSku', 'productType', 'categoryId', 'brandId', 'status', 'isFeatured', 'sellingPrice', 'createdAt', 'updatedAt'], productRows);
await bulk('StockItem', ['id', 'sku', 'productId', 'title', 'listPrice', 'sellingPrice', 'isActive', 'updatedAt'], stockRows);

const balances = [];
for (const store of stores) {
  for (const item of stockItems) {
    const seed = Number(item.id.replace(/\D/g, '').slice(-4) || 1);
    balances.push([id('perfbal_', balances.length), item.id, 2 + (seed % 30), 'AVAILABLE', store.id, new Date()]);
    balances.push([id('perfbal_', balances.length), item.id, seed % 5, 'BOOKED', store.id, new Date()]);
  }
}
// Only insert balances that do not already exist for the same (stockItem, bucket, store).
{
  const chunk = 300;
  for (let start = 0; start < balances.length; start += chunk) {
    const slice = balances.slice(start, start + chunk);
    const params = [];
    const tuples = slice.map((row) => `(${row.map((value) => `$${params.push(value)}`).join(',')})`);
    await client.query(
      `INSERT INTO "InventoryBalance" ("id","stockItemId","quantity","bucket","storeId","updatedAt")
       VALUES ${tuples.join(',')}
       ON CONFLICT ("stockItemId", "bucket", "storeId") DO UPDATE SET "quantity" = EXCLUDED."quantity"`,
      params,
    );
  }
}

const orderRows = [];
const collectableRows = [];
const lineRows = [];
let lineIndex = 0;
const allStock = [...stockItems.map((s) => ({ id: s.id, sku: s.sku, title: s.title, price: s.sellingPrice })), ...stockRows.map((s, index) => ({ id: id('perfstock_', index), sku: s[1], title: s[3], price: Number(s[4]) }))];

for (let o = 0; o < orderTarget; o += 1) {
  const status = ORDER_STATUSES[o % ORDER_STATUSES.length];
  const store = stores[o % stores.length];
  const customer = customers[o % Math.max(1, customers.length)];
  const item = allStock[o % allStock.length];
  const quantity = 1 + (o % 3);
  const unitPrice = Number(item.price);
  const gross = unitPrice * quantity;
  const orderDate = new Date(startedAt - (o % 180) * day - (o % 24) * 3600 * 1000);
  const lineStatus = LINE_STATUSES[ORDER_STATUSES.indexOf(status)];
  orderRows.push([
    id('perford_', o), `PERF-${String(o).padStart(7, '0')}`, store.id, orderDate, status, CHANNELS[o % CHANNELS.length], customer?.id ?? null,
    `Perf Customer ${o}`, `019${String(10000000 + o).slice(0, 8)}`, String(gross), String(gross + 60), '60.00',
    status === 'DELIVERED' ? 'DELIVERED' : status === 'DISPATCHED' ? 'IN_TRANSIT' : 'NOT_BOOKED',
    status === 'DELIVERED' || status === 'DISPATCHED' ? 'UNSETTLED' : 'NOT_APPLICABLE',
    new Date(startedAt - (o % 30) * 60 * 1000), new Date(startedAt - (o % 30) * 60 * 1000),
  ]);
  collectableRows.push([id('perfcol_', o), id('perford_', o), String(gross + 60), new Date(), new Date()]);
  const lineCount = 1 + (o % 2);
  for (let l = 0; l < lineCount; l += 1) {
    const lineItem = allStock[(o + l) % allStock.length];
    lineRows.push([
      id('perfline_', lineIndex), id('perford_', o), lineItem.id, l, lineItem.title, 'VARIANT', lineItem.sku,
      String(lineItem.price), '0', String(Number(lineItem.price) * quantity), quantity, lineStatus, String(lineItem.price), new Date(),
    ]);
    lineIndex += 1;
  }
}
await bulk('Order', ['id', 'code', 'storeId', 'orderDate', 'status', 'channel', 'customerId', 'customerName', 'customerPhone', 'grossAmount', 'lineDiscountTotal', 'deliveryCharge', 'courierStatus', 'settlementStatus', 'createdAt', 'updatedAt'], orderRows);
await bulk('OrderCollectable', ['id', 'orderId', 'amount', 'computedAt', 'updatedAt'], collectableRows);
await bulk('OrderLine', ['id', 'orderId', 'stockItemId', 'position', 'productTitle', 'productType', 'sku', 'listPrice', 'lineDiscount', 'lineTotal', 'quantity', 'status', 'unitPrice', 'updatedAt'], lineRows);

// Courier payments and associations for the reconciliation screens.
const paymentCount = Math.max(60, Math.round(orderTarget / 4));
const paymentRows = [];
for (let pay = 0; pay < paymentCount; pay += 1) {
  const amount = String(1500 + (pay % 40) * 250);
  paymentRows.push([
    id('perfpay_', pay), 'steadfast', `PERF-PAY-${String(pay).padStart(6, '0')}`, pay % 5 === 0 ? 'UNPAID' : pay % 9 === 0 ? 'UNVERIFIED' : 'PAID',
    amount, pay % 9 !== 0, amount, pay % 7 === 0 ? 1 : 0,
    new Date(startedAt - (pay % 90) * day), new Date(startedAt - (pay % 90) * day), new Date(), new Date(),
  ]);
}
await bulk('CourierPayment', ['id', 'provider', 'paymentId', 'status', 'amount', 'isVerified', 'apiTotalReceived', 'unmatchedOrderCount', 'paidAt', 'createdAt', 'updatedAt'], paymentRows.map((row) => [row[0], row[1], row[2], row[3], row[4], row[5], row[6], row[7], row[8], row[8], row[9]]));

const associationRows = [];
for (let pay = 0; pay < paymentCount; pay += 1) {
  for (let a = 0; a < 2; a += 1) {
    const orderIndex = (pay * 2 + a) % orderTarget;
    associationRows.push([
      id('perfassoc_', associationRows.length), id('perford_', orderIndex), String(700 + a * 100), 'AUTOMATIC', true, true, false, new Date(), new Date(), id('perfpay_', pay),
    ]);
  }
}
await bulk('OrderPaymentAssociation', ['id', 'orderId', 'amount', 'matchedBy', 'isActive', 'isIncluded', 'suppressAutomaticMatch', 'createdAt', 'updatedAt', 'courierPaymentId'], associationRows.map((row) => [row[0], row[1], row[2], row[3], row[4], row[5], row[6], row[7], row[8], row[9]]));

// Inventory movements for the movement-history screens (ORDER-typed, matching the check constraint).
const movementCount = Math.min(6000, orderTarget * 2);
const movementRows = [];
for (let m = 0; m < movementCount; m += 1) {
  const line = lineRows[m % lineRows.length];
  movementRows.push([
    id('perfmov_', m), line[2], m % 2 === 0 ? 'INCOMING_TRANSIT' : 'AVAILABLE', m % 2 === 0 ? 'AVAILABLE' : 'BOOKED', 1 + (m % 3),
    'ORDER_STATUS', 'ORDER', line[0], id('perfop_', m), false, new Date(startedAt - (m % 120) * day), line[0],
  ]);
}
await bulk('InventoryMovement', ['id', 'stockItemId', 'sourceBucket', 'destinationBucket', 'quantity', 'movementType', 'referenceType', 'referenceId', 'operationId', 'isSystem', 'createdAt', 'orderLineId'], movementRows);

await client.query('COMMIT');

const counts = await client.query(`SELECT
  (SELECT count(*) FROM "Order") AS orders,
  (SELECT count(*) FROM "OrderLine") AS lines,
  (SELECT count(*) FROM "CourierPayment") AS payments,
  (SELECT count(*) FROM "Customer") AS customers,
  (SELECT count(*) FROM "Product") AS products,
  (SELECT count(*) FROM "InventoryMovement") AS movements`);
console.log('Volume ready', counts.rows[0]);
await client.end();
