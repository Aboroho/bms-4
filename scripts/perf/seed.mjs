#!/usr/bin/env node
/**
 * Fixed-seed performance dataset (Stages 1 and 11).
 *
 * Writes a deterministic synthetic dataset straight into a disposable database:
 * stores, catalogue (products/variants/stock items), balances, customers,
 * orders/order lines/collectables and inventory movements. Row content is
 * derived from the row index, so the same scale always produces the same data
 * and before/after runs are comparable.
 *
 *   PERF_DATABASE_URL=postgresql://... node scripts/perf/seed.mjs medium
 *
 * Scales: small (1x), medium (5x), stress (20x) of the base counts below.
 */
import pg from 'pg';
import { assertDisposableDatabase } from './guard.mjs';

const BASE = { stores: 2, categories: 5, products: 60, variantsPerProduct: 2, customers: 100, orders: 1000, linesPerOrder: 2, movements: 4000 };
const SCALES = { small: 1, medium: 5, stress: 20 };
const ORDER_STATUSES = ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'PACKAGED', 'DISPATCHED', 'DELIVERED', 'RETURNED', 'CANCELLED'];
const LINE_STATUSES = ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'PACKAGED', 'DISPATCHED', 'DELIVERED', 'RETURNED', 'CANCELLED'];
const CHANNELS = ['FACEBOOK', 'IN_STORE', 'WEBSITE', 'OTHER'];

const scaleName = process.argv[2] ?? 'small';
if (!(scaleName in SCALES)) {
  console.error(`Unknown scale "${scaleName}". Use small, medium or stress.`);
  process.exit(1);
}
const scale = SCALES[scaleName];
const { dbName, host } = assertDisposableDatabase(process.env.PERF_DATABASE_URL);
console.log(`Seeding ${scaleName} (${scale}x) into ${dbName} on ${host}`);

const client = new pg.Client({ connectionString: process.env.PERF_DATABASE_URL });
await client.connect();

const startedAt = Date.now();
const day = 24 * 60 * 60 * 1000;
const id = (prefix, index) => `${prefix}${String(index).padStart(8, '0')}`;
const pad = (index, width) => String(index).padStart(width, '0');

async function bulk(table, columns, rows) {
  if (rows.length === 0) return;
  const chunk = 500;
  for (let start = 0; start < rows.length; start += chunk) {
    const slice = rows.slice(start, start + chunk);
    const params = [];
    const tuples = slice.map((row) => `(${row.map((value) => `$${params.push(value)}`).join(',')})`);
    await client.query(`INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(',')}) VALUES ${tuples.join(',')}`, params);
  }
}

async function truncateAll() {
  // Order matters for FKs; the seed only writes these tables.
  const tables = ['OrderPaymentAssociation', 'CourierPayment', 'InventoryMovement', 'InventoryBalance', 'OrderCollectable', 'OrderLine', 'Order', 'StockItem', 'Product', 'Category', 'Customer', 'Store', 'Brand'];
  await client.query(`TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
}

await truncateAll();
await client.query('BEGIN');

const storeCount = BASE.stores;
for (let s = 0; s < storeCount; s += 1) {
  await client.query('INSERT INTO "Store" ("id","name","code","type","isActive","updatedAt") VALUES ($1,$2,$3,$4,true,now())', [
    id('store_', s), `Perf Store ${s + 1}`, `PERF${s + 1}`, s === 0 ? 'STORE' : 'WAREHOUSE',
  ]);
}

const categoryCount = BASE.categories * scale;
for (let c = 0; c < categoryCount; c += 1) {
  await client.query('INSERT INTO "Category" ("id","name","slug","isActive","updatedAt") VALUES ($1,$2,$3,true,now())', [
    id('cat_', c), `Category ${c}`, `category-${c}`,
  ]);
}

const productCount = BASE.products * scale;
const productRows = [];
for (let p = 0; p < productCount; p += 1) {
  productRows.push([id('prod_', p), `Perf Product ${pad(p, 6)}`, `perf-product-${p}`, `PERF-BASE-${p}`, 'VARIANT', id('cat_', p % categoryCount), 'ACTIVE', p % 7 === 0, String(500 + (p % 50) * 25), new Date(startedAt - (p % 365) * day), new Date()]);
}
await bulk('Product', ['id', 'title', 'slug', 'baseSku', 'productType', 'categoryId', 'status', 'isFeatured', 'sellingPrice', 'createdAt', 'updatedAt'], productRows);

const variantStockItems = [];
const stockRows = [];
for (let p = 0; p < productCount; p += 1) {
  for (let v = 0; v < BASE.variantsPerProduct; v += 1) {
    const n = p * BASE.variantsPerProduct + v;
    const stockItemId = id('stock_', n);
    variantStockItems.push(stockItemId);
    stockRows.push([stockItemId, `PERF-SKU-${n}`, id('prod_', p), `Perf Product ${pad(p, 6)} / ${v}`, String(500 + (p % 50) * 25), String(v === 0 ? 500 + (p % 50) * 25 : 520 + (p % 50) * 25), true, new Date()]);
  }
}
await bulk('StockItem', ['id', 'sku', 'productId', 'title', 'listPrice', 'sellingPrice', 'isActive', 'updatedAt'], stockRows);

const balanceRows = [];
for (let s = 0; s < storeCount; s += 1) {
  for (const stockItemId of variantStockItems) {
    const seed = Number(stockItemId.slice(-4));
    balanceRows.push([id('bal_', balanceRows.length), stockItemId, s === 0 && seed % 11 === 0 ? 0 : 1 + (seed % 40), 'AVAILABLE', id('store_', s), new Date()]);
    balanceRows.push([id('bal_', balanceRows.length), stockItemId, seed % 7, 'BOOKED', id('store_', s), new Date()]);
  }
}
await bulk('InventoryBalance', ['id', 'stockItemId', 'quantity', 'bucket', 'storeId', 'updatedAt'], balanceRows);

const customerCount = BASE.customers * scale;
const customerRows = [];
for (let c = 0; c < customerCount; c += 1) {
  customerRows.push([id('cust_', c), `CUST-${pad(c, 7)}`, `Perf Customer ${c}`, `017${pad(c % 1000000, 8)}`, 'ACTIVE', new Date()]);
}
await bulk('Customer', ['id', 'code', 'name', 'primaryPhone', 'status', 'updatedAt'], customerRows);

const orderCount = BASE.orders * scale;
const orderRows = [];
const collectableRows = [];
for (let o = 0; o < orderCount; o += 1) {
  const status = ORDER_STATUSES[o % ORDER_STATUSES.length];
  const store = id('store_', o % storeCount);
  const customer = id('cust_', o % customerCount);
  const orderDate = new Date(startedAt - (o % 180) * day - (o % 24) * 60 * 60 * 1000);
  const gross = 500 + (o % 20) * 100;
  orderRows.push([
    id('ord_', o), `PERF-${pad(o, 8)}`, store, orderDate, status, CHANNELS[o % CHANNELS.length], customer,
    `Perf Customer ${o % customerCount}`, `017${pad((o % customerCount) % 1000000, 8)}`, String(gross), String(gross + 60), '60.00',
    o % 40 === 0, status === 'DELIVERED' ? 'DELIVERED' : status === 'DISPATCHED' ? 'IN_TRANSIT' : 'NOT_BOOKED',
    status === 'DELIVERED' || status === 'DISPATCHED' ? 'UNSETTLED' : 'NOT_APPLICABLE',
    new Date(startedAt - (o % 30) * 60 * 1000),
    new Date(startedAt - (o % 30) * 60 * 1000),
  ]);
  collectableRows.push([id('col_', o), id('ord_', o), String(gross + 60), new Date(), new Date()]);
}
await bulk('Order', ['id', 'code', 'storeId', 'orderDate', 'status', 'channel', 'customerId', 'customerName', 'customerPhone', 'grossAmount', 'lineDiscountTotal', 'deliveryCharge', 'attentionNeeded', 'courierStatus', 'settlementStatus', 'createdAt', 'updatedAt'], orderRows);
await bulk('OrderCollectable', ['id', 'orderId', 'amount', 'computedAt', 'updatedAt'], collectableRows);

const lineRows = [];
let lineIndex = 0;
for (let o = 0; o < orderCount; o += 1) {
  const status = ORDER_STATUSES[o % ORDER_STATUSES.length];
  const lineStatus = LINE_STATUSES[ORDER_STATUSES.indexOf(status)];
  for (let l = 0; l < BASE.linesPerOrder; l += 1) {
    const n = (o * BASE.linesPerOrder + l) % variantStockItems.length;
    const stockItemId = variantStockItems[n];
    const unitPrice = 500 + (o % 20) * 100;
    const quantity = 1 + ((o + l) % 3);
    lineRows.push([
      id('line_', lineIndex), id('ord_', o), stockItemId, l, `Perf Product ${n}`, 'VARIANT', `PERF-SKU-${n}`,
      String(unitPrice), '0', String(unitPrice * quantity), quantity, lineStatus, String(unitPrice), new Date(),
    ]);
    lineIndex += 1;
  }
}
await bulk('OrderLine', ['id', 'orderId', 'stockItemId', 'position', 'productTitle', 'productType', 'sku', 'listPrice', 'lineDiscount', 'lineTotal', 'quantity', 'status', 'unitPrice', 'updatedAt'], lineRows);

// Courier payments and their order associations: the payment list aggregates
// these two tables, so the plans need realistic cardinality.
const paymentCount = 160 * scale;
const paymentRows = [];
for (let pay = 0; pay < paymentCount; pay += 1) {
  paymentRows.push([
    id('pay_', pay), 'steadfast', `PERF-PAY-${pay}`, pay % 5 === 0 ? 'UNPAID' : pay % 7 === 0 ? 'UNVERIFIED' : 'PAID',
    String(2000 + (pay % 50) * 300), pay % 7 !== 0, String(2000 + (pay % 50) * 300), 0, new Date(startedAt - (pay % 90) * day), new Date(startedAt - (pay % 90) * day), new Date(), new Date(),
  ]);
}
await bulk('CourierPayment', ['id', 'provider', 'paymentId', 'status', 'amount', 'isVerified', 'apiTotalReceived', 'unmatchedOrderCount', 'paidAt', 'createdAt', 'updatedAt'], paymentRows.map((row) => [row[0], row[1], row[2], row[3], row[4], row[5], row[6], row[7], row[8], row[8], row[9]]));

const associationRows = [];
for (let pay = 0; pay < paymentCount; pay += 1) {
  for (let a = 0; a < 3; a += 1) {
    const orderIndex = (pay * 3 + a) % orderCount;
    const included = a < 2;
    associationRows.push([
      id('assoc_', associationRows.length), id('ord_', orderIndex), String(2000 + (pay % 50) * 300), included ? String(600 + a * 100) : '0',
      'AUTOMATIC', included, included, false, new Date(), new Date(), id('pay_', pay),
    ]);
  }
}
await bulk('OrderPaymentAssociation', ['id', 'orderId', 'amount', 'matchedBy', 'isActive', 'isIncluded', 'suppressAutomaticMatch', 'createdAt', 'updatedAt', 'courierPaymentId'], associationRows.map((row) => [row[0], row[1], row[3], row[4], row[5], row[6], row[7], row[8], row[9], row[10]]));

const movementCount = BASE.movements * scale;
const movementRows = [];
for (let m = 0; m < movementCount; m += 1) {
  const stockItemId = variantStockItems[m % variantStockItems.length];
  movementRows.push([
    id('mov_', m), stockItemId, m % 2 === 0 ? 'INCOMING_TRANSIT' : 'AVAILABLE', m % 2 === 0 ? 'AVAILABLE' : 'BOOKED', 1 + (m % 5), 'PURCHASE_RECEIPT',
    'ORDER', id('line_', m % lineIndex), id('op_', m), false, new Date(startedAt - (m % 180) * day), id('line_', m % lineIndex),
  ]);
}
await bulk('InventoryMovement', ['id', 'stockItemId', 'sourceBucket', 'destinationBucket', 'quantity', 'movementType', 'referenceType', 'referenceId', 'operationId', 'isSystem', 'createdAt', 'orderLineId'], movementRows);

await client.query('COMMIT');

const counts = await client.query(`SELECT
  (SELECT count(*) FROM "Product") AS products,
  (SELECT count(*) FROM "Order") AS orders,
  (SELECT count(*) FROM "OrderLine") AS lines,
  (SELECT count(*) FROM "InventoryMovement") AS movements,
  (SELECT count(*) FROM "CourierPayment") AS payments`);
console.log('Seeded', counts.rows[0]);
await client.end();
