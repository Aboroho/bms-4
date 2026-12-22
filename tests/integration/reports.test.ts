import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { changeOrderStatus, createOrder, recordCollectedAmount, recordLineStatusChanges, markOrderDispatched } from '@/features/orders/server';
import { bookConsignment } from '@/features/courier/server';
import { createReturn, markReturned } from '@/features/returns/server';
import { applyRackTask, createRack } from '@/features/inventory/server';
import { confirmReadyParcelBatch, setReadyParcelDecision, startReadyParcelBatch } from '@/features/inventory/server';
import { runReport, type ReportFilters } from '@/features/reports/server';
import { toCsv, toPdf, toXlsx } from '@/features/reports/server';
import { orderProfitDetail } from '@/features/reports/server';
import { enqueueExport, processQueue, getExportForDownload } from '@/features/reports/server';
import { businessDateKey, businessDayRange } from '@/lib/dates';
import { dec } from '@/lib/money';
import type { PermissionKey } from '@/lib/permissions';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;
const originalNodeEnv = process.env.NODE_ENV;
const env = process.env as Record<string, string | undefined>;

function setNodeEnv(value: string | undefined) {
  env.NODE_ENV = value;
}

type OrderOptions = {
  quantity?: number;
  unitPrice?: string;
  delivery?: string;
  channel?: 'FACEBOOK' | 'IN_STORE' | 'OTHER';
  orderDate?: string;
  amountPaid?: string | null;
};

/** Creates an order; delivery/collection is left to each test so the numbers stay explicit. */
async function makeOrder(options: OrderOptions = {}) {
  const { quantity = 1, unitPrice = '1000.00', delivery = '60.00', channel = 'FACEBOOK', orderDate = '', amountPaid = null } = options;
  // Delivery comes from the store's own rules now, so the fixture sets the rate
  // it is asserting instead of passing an amount the server would ignore.
  if (channel !== 'IN_STORE') {
    await prisma.store.update({ where: { id: storeId }, data: { defaultDeliveryCharge: delivery } });
  }
  const created = await createOrder(admin, {
    storeId,
    channel,
    orderDate,
    customerId: null,
    customerName: unique('Report Buyer'),
    customerPhone: '01712345678',
    customerAltPhone: null,
    saveCustomer: false,
    deliveryAddress: '9 Report Road',
    deliveryDistrict: 'Bogura',
    deliveryUpazila: 'Sadar',
    deliveryNote: null,
    internalNote: null,
    courierNote: null,
    lines: [{ stockItemId, quantity, unitPrice, discountType: null, discountValue: null }],
    deliveryCharge: delivery,
    orderDiscountType: null,
    orderDiscountValue: null,
    amountPaid,
    idempotencyKey: unique('report-order'),
  });
  return created;
}

async function advance(orderId: string, statuses: Array<'CONFIRMED' | 'DISPATCHED' | 'DELIVERED'>) {
  for (const status of statuses) {
    if (status === 'CONFIRMED') {
      await changeOrderStatus(admin, { orderId, status: 'CONFIRMED', reason: `Test ${status}` });
    } else if (status === 'DISPATCHED') {
      await bookConsignment(admin, {
        orderId,
        recipientName: 'Report Buyer',
        recipientPhone: '01712345678',
        recipientAddress: '9 Report Road, Bogura',
        codAmount: '1060.00',
        note: null,
        consignmentId: unique('DEMO-C'),
      });
      await markOrderDispatched(admin, { orderId, note: `Test ${status}`, confirmRackOutWarning: true });
    } else {
      const order = await prisma.order.findUniqueOrThrow({
        where: { id: orderId },
        // Dispatch lives on the order; its undelivered lines stay reserving.
        select: { version: true, lines: { where: { status: { in: ['DISPATCHED', 'CONFIRMED', 'READY_TO_DISPATCH'] } }, select: { id: true, quantity: true } } },
      });
      if (order.lines.length > 0) {
        await recordLineStatusChanges(admin, {
          orderId,
          expectedVersion: order.version,
          idempotencyKey: unique('report-delivery'),
          reason: `Test ${status}`,
          changes: order.lines.map((line) => ({ lineId: line.id, quantity: line.quantity, targetStatus: 'DELIVERED' as const })),
        });
      }
    }
  }
}

const RANGE = () => {
  const today = businessDateKey(new Date());
  return { from: today, to: today };
};

const filters = (overrides: ReportFilters = {}): ReportFilters => ({ storeIds: [storeId], ...overrides });

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

afterEach(() => {
  setNodeEnv(originalNodeEnv);
});

beforeEach(async () => {
  setNodeEnv('development');
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title: unique('Report shoe'),
    baseSku: unique('RPT').toUpperCase(),
    productType: 'VARIANT',
    categoryId: category.id,
    brandId: null,
    description: null,
    sellingPrice: '1000.00',
    discountPrice: null,
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [],
    variants: [{ sku: unique('RPTV').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '1000.00', cost: '600.00', isActive: true }],
  });
  stockItemId = (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
  await seedStockIn(prisma, { storeId, stockItemId, quantity: 50, actorName: admin.name });
});

describe('profit and loss rules', () => {
  it('online: uses the shared collected amount and qualifying cost formula', async () => {
    const order = await makeOrder({ quantity: 1, unitPrice: '1000.00', delivery: '60.00' });
    await advance(order.id, ['CONFIRMED', 'DISPATCHED', 'DELIVERED']);
    // The courier collects the full customer collectable (1060).
    await recordCollectedAmount(admin, order.id, '1060.00');

    const detail = await orderProfitDetail(order.id);
    expect(detail.totals.collected.toFixed(2)).toBe('1060.00');
    expect(detail.totals.productCost.toFixed(2)).toBe('600.00');
    // Customer-billed delivery is context only; it is not subtracted from shared P/L.
    expect(detail.totals.customerDeliveryCharge.toFixed(2)).toBe('60.00');
    expect(detail.totals.courierCharge.toFixed(2)).toBe('0.00');
    // 1060 − 600 = 460
    expect(detail.totals.profit.toFixed(2)).toBe('460.00');
  });

  it('subtracts every charge record from net received and adds no separate deduction column', async () => {
    const order = await makeOrder({ quantity: 1, unitPrice: '1000.00', delivery: '60.00' });
    await advance(order.id, ['CONFIRMED', 'DISPATCHED', 'DELIVERED']);
    await recordCollectedAmount(admin, order.id, '1060.00');

    // Charges are records, not order columns: net received = Σ collections − Σ charges.
    await prisma.orderCharge.createMany({
      data: [
        { orderId: order.id, amount: '10.00', chargeType: 'COURIER_DELIVERY', source: 'COURIER', chargedAt: new Date() },
        { orderId: order.id, amount: '20.00', chargeType: 'COURIER_COD', source: 'COURIER', chargedAt: new Date() },
        { orderId: order.id, amount: '30.00', chargeType: 'COURIER_OTHER', source: 'COURIER', chargedAt: new Date() },
        { orderId: order.id, amount: '40.00', chargeType: 'COURIER_RETURN', source: 'COURIER', chargedAt: new Date() },
      ],
    });

    const detail = await orderProfitDetail(order.id);
    expect(detail.totals.collected.toFixed(2)).toBe('1060.00');
    expect(detail.totals.netReceived.toFixed(2)).toBe('960.00');
    expect(detail.totals.courierDeliveryCharge.toFixed(2)).toBe('10.00');
    expect(detail.totals.codCharge.toFixed(2)).toBe('20.00');
    // 1060 − 100 charges − 600 cost = 360
    expect(detail.totals.profit.toFixed(2)).toBe('360.00');
    // Nothing is persisted on the order: the P/L is derived from records every time.
    const orderColumns = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(Object.keys(orderColumns)).not.toContain('profitLossAmount');
  });

  it('subtracts refund records from net received', async () => {
    const order = await makeOrder({ quantity: 1, unitPrice: '1000.00', delivery: '0.00' });
    await advance(order.id, ['CONFIRMED', 'DISPATCHED', 'DELIVERED']);
    await recordCollectedAmount(admin, order.id, '1000.00');
    await prisma.refund.create({
      data: {
        orderId: order.id,
        code: unique('REF'),
        amount: '100.00',
        method: 'CASH',
        reasonKind: 'OTHER',
        note: 'Price adjustment after delivery',
        refundDate: new Date(),
      },
    });

    const detail = await orderProfitDetail(order.id);
    expect(detail.totals.refunds.toFixed(2)).toBe('100.00');
    // 1000 − 100 refund − 600 cost = 300
    expect(detail.totals.profit.toFixed(2)).toBe('300.00');
  });

  it('in store: collected − cost, with no delivery or courier charge', async () => {
    // An in-store sale is handed over and settled at the counter on creation (spec 7.4).
    const order = await makeOrder({ quantity: 2, unitPrice: '500.00', delivery: '0.00', channel: 'IN_STORE' });

    const detail = await orderProfitDetail(order.id);
    expect(detail.order.mode).toBe('In store');
    // The till took the full collectable: 2 × 500 = 1000.
    expect(detail.totals.collected.toFixed(2)).toBe('1000.00');
    expect(detail.totals.productCost.toFixed(2)).toBe('1200.00');
    // Charging 1000 for goods that cost 1200 is a 200 loss, and no delivery fee is invented.
    expect(detail.totals.customerDeliveryCharge.toFixed(2)).toBe('0.00');
    expect(detail.totals.profit.toFixed(2)).toBe('-200.00');
  });

  it('an undelivered online order has collected nothing but is not a profit', async () => {
    const order = await makeOrder({ quantity: 1 });
    await advance(order.id, ['CONFIRMED', 'DISPATCHED']);

    const detail = await orderProfitDetail(order.id);
    expect(detail.totals.collected.toFixed(2)).toBe('0.00');
    // Order-profit detail waits for a courier outcome and does not realize in-flight cost.
    expect(detail.totals.productCost.toFixed(2)).toBe('0.00');
    expect(detail.totals.profit.toFixed(2)).toBe('0.00');
  });

  it('includes physically rack-out Packaged cost in aggregate P&L while order-profit detail waits for courier outcomes', async () => {
    const order = await makeOrder({ quantity: 1 });
    await advance(order.id, ['CONFIRMED']);
    await bookConsignment(admin, {
      orderId: order.id,
      recipientName: 'Report Buyer',
      recipientPhone: '01712345678',
      recipientAddress: '9 Report Road, Bogura',
      codAmount: '1060.00',
      note: null,
      consignmentId: unique('DEMO-C'),
    });

    const rack = await createRack(admin, { storeId, number: 1, idempotencyKey: unique('report-ready-rack') });
    const pending = await prisma.rackPending.findUniqueOrThrow({ where: { storeId_stockItemId: { storeId, stockItemId } } });
    // A pending rack task blocks the Ready Parcel pick, so the whole seeded
    // quantity is racked in: 50 in, nothing left pending.
    await applyRackTask(admin, {
      rackId: rack.id,
      stockItemId,
      task: 'IN',
      quantity: 50,
      expectedStockVersion: 0,
      expectedPendingVersion: pending.version,
      idempotencyKey: unique('report-ready-rack-in'),
    });
    expect(await prisma.rackPending.findUniqueOrThrow({ where: { storeId_stockItemId: { storeId, stockItemId } } }))
      .toMatchObject({ pendingIn: 0, pendingOut: 0 });

    const started = await startReadyParcelBatch(admin, { storeId, idempotencyKey: unique('report-ready-start') });
    const batch = await prisma.readyParcelBatch.findUniqueOrThrow({ where: { id: started.batchId } });
    const entry = await prisma.readyParcelBatchOrder.findFirstOrThrow({ where: { batchId: batch.id } });
    await setReadyParcelDecision(admin, {
      storeId,
      batchId: batch.id,
      expectedBatchVersion: batch.version,
      entryId: entry.id,
      expectedEntryVersion: entry.version,
      decision: 'PACKAGED',
      idempotencyKey: unique('report-ready-package'),
    });
    const currentBatch = await prisma.readyParcelBatch.findUniqueOrThrow({ where: { id: batch.id } });
    await confirmReadyParcelBatch(admin, {
      storeId,
      batchId: batch.id,
      expectedBatchVersion: currentBatch.version,
      idempotencyKey: unique('report-ready-confirm'),
    });

    const report = await runReport(admin, 'profit-and-loss', filters(), RANGE());
    const row = report!.table.rows.find((entry) => entry.__id === order.id)!;
    expect(row).toMatchObject({ status: 'PACKAGED', productCost: '0.00', profit: '0.00' });
    const pickList = await runReport(admin, 'ready-to-dispatch', filters(), RANGE());
    expect(pickList!.table.rows).toHaveLength(0);
    const dispatchSheet = await runReport(admin, 'dispatch-today', filters(), RANGE());
    expect(dispatchSheet!.table.rows).toHaveLength(1);
    expect(dispatchSheet!.table.rows[0]).toMatchObject({ reserved: 1 });
    expect(dispatchSheet!.headline.find((item) => item.label === 'Still Booked')?.value).toBe('1');

    // Only Delivered, Exchanged, and Exchange Processing quantities qualify for shared P/L.
    const detail = await orderProfitDetail(order.id);
    expect(detail.lines[0]?.status).toBe('PACKAGED');
    expect(detail.totals.productCost.toFixed(2)).toBe('0.00');
  });

  it('counts the up-front payment for an online order before the courier settles', async () => {
    const order = await makeOrder({ quantity: 1, amountPaid: '300.00' });
    await advance(order.id, ['CONFIRMED', 'DISPATCHED', 'DELIVERED']);

    const detail = await orderProfitDetail(order.id);
    // 300 collected once − 600 qualifying cost; customer-billed delivery is not deducted.
    expect(detail.totals.collected.toFixed(2)).toBe('300.00');
    expect(detail.totals.profit.toFixed(2)).toBe('-300.00');
  });

  it('a restocked return gives the cost back', async () => {
    const order = await makeOrder({ quantity: 1 });
    await advance(order.id, ['CONFIRMED', 'DISPATCHED', 'DELIVERED']);

    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: order.id } });
    const created = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: line.id, quantity: 1 }],
      reasonKind: 'WRONG_SIZE',
      note: null,
    });
    expect(created.returnCode).toMatch(/^RET-/);
    const returnLine = await prisma.orderLine.findUniqueOrThrow({ where: { id: line.id }, select: { status: true } });
    expect(returnLine.status).toBe('RETURN_PROCESSING');
    await markReturned(admin, {
      orderId: order.id,
      changes: [{ lineId: line.id, quantity: 1, targetStatus: 'RETURNED', storeId }],
      reason: 'Customer sent it back',
      idempotencyKey: unique('report-return'),
    });

    const detail = await orderProfitDetail(order.id);
    // The parcel came back and the unit is sellable again: no revenue, no cost, no phantom loss.
    expect(detail.totals.productCost.toFixed(2)).toBe('0.00');
    expect(detail.totals.profit.toFixed(2)).toBe('0.00');
  });

  it('excludes damaged quantities from qualifying historical cost', async () => {
    const order = await makeOrder({ quantity: 1 });
    await advance(order.id, ['CONFIRMED', 'DISPATCHED', 'DELIVERED']);

    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: order.id } });
    const created = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: line.id, quantity: 1 }],
      reasonKind: 'DEFECTIVE',
      note: null,
    });
    expect(created.entryIds).toHaveLength(1);
    await markReturned(admin, {
      orderId: order.id,
      changes: [{ lineId: line.id, quantity: 1, targetStatus: 'DAMAGED', storeId }],
      reason: 'Arrived damaged',
      idempotencyKey: unique('report-return'),
    });

    const detail = await orderProfitDetail(order.id);
    // Damaged quantities are deliberately excluded from the shared P/L cost set.
    expect(detail.totals.productCost.toFixed(2)).toBe('0.00');
    expect(detail.totals.profit.toFixed(2)).toBe('0.00');
  });

  it('refuses report access without reports.view at the engine boundary', async () => {
    const viewer = await createUserContext(prisma, { isSuperAdmin: false, permissions: [] });
    const result = await runReport(viewer, 'sales-by-date', filters(), RANGE());
    expect(result).toBeNull();
  });

  it('refuses the profit report without reports.profit', async () => {
    const viewer = await createUserContext(prisma, { isSuperAdmin: false, permissions: ['reports.financials.view'] });
    const result = await runReport(viewer, 'profit-and-loss', filters(), RANGE());
    expect(result).toBeNull();
  });

  it('protects purchase-cost reports with costs.view at the engine boundary', async () => {
    const viewer = await createUserContext(prisma, { isSuperAdmin: false, permissions: ['reports.purchases.view'] });
    expect(await runReport(viewer, 'purchase-costs', filters(), RANGE())).toBeNull();
    expect(await runReport(viewer, 'purchases-by-supplier', filters(), RANGE())).toBeNull();

    const costViewer = await createUserContext(prisma, {
      isSuperAdmin: false,
      permissions: ['reports.purchases.view', 'costs.view'],
      storeIds: [storeId],
    });
    expect(await runReport(costViewer, 'purchase-costs', filters(), RANGE())).not.toBeNull();
  });

  it('protects stock-movement reports with inventory.movements.view', async () => {
    const viewer = await createUserContext(prisma, { isSuperAdmin: false, permissions: ['reports.inventory.view'] });
    expect(await runReport(viewer, 'stock-movement', filters(), RANGE())).toBeNull();

    const movementViewer = await createUserContext(prisma, {
      isSuperAdmin: false,
      permissions: ['reports.inventory.view', 'inventory.movements.view'],
      storeIds: [storeId],
    });
    expect(await runReport(movementViewer, 'stock-movement', filters(), RANGE())).not.toBeNull();
  });
});

describe('sales reports', () => {
  it('realises only what the customer kept, and keeps collectable separate', async () => {
    const delivered = await makeOrder({ quantity: 2, unitPrice: '1000.00' });
    await advance(delivered.id, ['CONFIRMED', 'DISPATCHED', 'DELIVERED']);
    // A second order still on the road: order book, not revenue.
    await makeOrder({ quantity: 1, unitPrice: '1000.00' });

    const result = await runReport(admin, 'sales-by-date', filters(), RANGE());
    expect(result).not.toBeNull();
    const row = result!.table.rows[0]!;
    expect(row.units).toBe(3);
    // Two delivered units at 1000 realise; the in-transit one does not.
    expect(row.netSales).toBe('2000.00');

    const channel = await runReport(admin, 'sales-by-channel', filters(), RANGE());
    expect(channel!.table.rows[0]!.netSales).toBe('2000.00');

    const totals = await runReport(admin, 'order-totals', filters(), RANGE());
    // Collectable is the whole order book, including the order in transit.
    expect(totals!.table.totals!.collectable).toBe('3120.00');
  });

  it('derives gross, discounts, units and realised sales from the same line scope in SQL', async () => {
    const delivered = await makeOrder({ quantity: 2, unitPrice: '1250.00' });
    await advance(delivered.id, ['CONFIRMED', 'DISPATCHED', 'DELIVERED']);
    await makeOrder({ quantity: 3, unitPrice: '400.00' });

    // Independent recomputation of the pre-optimisation formulas.
    const { start, end } = businessDayRange(RANGE().from, RANGE().to);
    const lines = await prisma.orderLine.findMany({
      where: { order: { orderDate: { gte: start, lte: end }, storeId, status: { not: 'CANCELLED' } } },
      select: { quantity: true, lineTotal: true, lineDiscount: true, status: true },
    });
    const expectedGross = lines.reduce((sum, line) => sum.plus(dec(line.lineTotal)).plus(dec(line.lineDiscount)), dec(0));
    const expectedDiscounts = lines.reduce((sum, line) => sum.plus(dec(line.lineDiscount)), dec(0));
    const expectedUnits = lines.reduce((sum, line) => sum + line.quantity, 0);
    const expectedNet = lines.reduce(
      (sum, line) => (['DELIVERED', 'EXCHANGED'].includes(line.status) ? sum.plus(dec(line.lineTotal)) : sum),
      dec(0),
    );
    expect(expectedGross.toFixed(2)).toBe('3700.00');
    expect(expectedNet.toFixed(2)).toBe('2500.00');

    const byDate = await runReport(admin, 'sales-by-date', filters(), RANGE());
    expect(byDate!.table.totals!.gross).toBe(expectedGross.toFixed(2));
    expect(byDate!.table.totals!.discounts).toBe(expectedDiscounts.toFixed(2));
    expect(byDate!.table.totals!.netSales).toBe(expectedNet.toFixed(2));
    expect(byDate!.table.totals!.units).toBe(expectedUnits);

    const byChannel = await runReport(admin, 'sales-by-channel', filters(), RANGE());
    expect(byChannel!.table.rows).toHaveLength(1);
    expect(byChannel!.table.rows[0]!.orders).toBe(2);
    expect(byChannel!.table.rows[0]!.units).toBe(expectedUnits);
    expect(byChannel!.table.rows[0]!.netSales).toBe(expectedNet.toFixed(2));
    // 2500 realised over 2 orders.
    expect(byChannel!.table.rows[0]!.averageOrderValue).toBe('1250.00');

    const byProduct = await runReport(admin, 'sales-by-product', filters(), RANGE());
    expect(byProduct!.table.rows).toHaveLength(1);
    expect(byProduct!.table.rows[0]!.units).toBe(expectedUnits);
    expect(byProduct!.table.rows[0]!.netSales).toBe(expectedNet.toFixed(2));

    // The same scope with one store filter swapped must not leak the other store.
    const otherStore = await createStore(prisma);
    const isolated = await runReport(admin, 'sales-by-date', { storeIds: [otherStore.id] }, RANGE());
    expect(isolated!.table.totals!.units).toBe(0);
    expect(isolated!.table.totals!.netSales).toBe('0.00');
  });
});

describe('stock reports', () => {
  it('reports derived on-hand as Available plus Booked and keeps sellable availability separate', async () => {
    await makeOrder({ quantity: 3 });
    const result = await runReport(admin, 'current-stock', filters(), RANGE());
    const row = result!.table.rows.find((entry) => String(entry.sku).startsWith('RPT'));
    expect(row).toBeTruthy();
    // An order reserves from Available into Booked; derived on-hand stays 50.
    expect(row!.onHand).toBe(50);
    expect(row!.booked).toBe(3);
    expect(row!.available).toBe(47);
    expect(result!.table.totals).toMatchObject({ onHand: 50, booked: 3, available: 47 });
    expect(result!.table.columns.some((column) => column.label === 'Current stock')).toBe(false);
  });

  it('shows the ledger movement for the period', async () => {
    const result = await runReport(admin, 'stock-movement', filters(), RANGE());
    const row = result!.table.rows[0]!;
    expect(row.opening).toBe(0);
    expect(row.in).toBe(50);
    expect(row.closing).toBe(50);
  });

  it('pins a non-administrator movement report to permitted stores even if filters are tampered with', async () => {
    const otherStoreId = (await createStore(prisma)).id;
    await seedStockIn(prisma, { storeId: otherStoreId, stockItemId, quantity: 7, actorName: admin.name });
    const limited = await createUserContext(prisma, {
      isSuperAdmin: false,
      permissions: ['reports.inventory.view', 'inventory.movements.view'],
      storeIds: [storeId],
    });

    const tampered = await runReport(limited, 'stock-movement', { storeIds: [otherStoreId] }, RANGE());
    expect(tampered?.table.rows).toHaveLength(0);
    const defaultScoped = await runReport(limited, 'stock-movement', { storeIds: null }, RANGE());
    expect(defaultScoped?.table.rows[0]).toMatchObject({ in: 50, closing: 50 });
  });
});

describe('exports', () => {
  it('writes a CSV with the totals row and a real xlsx zip', async () => {
    const order = await makeOrder({ quantity: 1 });
    await advance(order.id, ['CONFIRMED', 'DISPATCHED', 'DELIVERED']);
    const result = (await runReport(admin, 'profit-and-loss', filters(), RANGE()))!;
    const csv = toCsv(result, RANGE());
    expect(csv).toContain('Profit and loss');
    expect(csv.split('\n')[0]).toContain('Profit and loss');
    expect(csv).toContain('Total');

    const xlsx = toXlsx(result, RANGE());
    // OOXML is a zip: PK header, and the sheet part is inside.
    expect(xlsx[0]).toBe(0x50);
    expect(xlsx[1]).toBe(0x4b);
    expect(xlsx.byteLength).toBeGreaterThan(800);

    const pdf = toPdf(result, RANGE());
    const head = new TextDecoder().decode(pdf.slice(0, 8));
    expect(head.startsWith('%PDF-1.4')).toBe(true);
  });
});

describe('background exports', () => {
  it('rejects queue requests the user is not permitted to run', async () => {
    const exportOnly = await createUserContext(prisma, { isSuperAdmin: false, permissions: ['reports.export'] });
    await expect(enqueueExport(exportOnly, {
      slug: 'sales-by-date',
      format: 'csv',
      range: RANGE(),
      filters: filters(),
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const viewOnly = await createUserContext(prisma, { isSuperAdmin: false, permissions: ['reports.sales.view'], storeIds: [storeId] });
    await expect(enqueueExport(viewOnly, {
      slug: 'sales-by-date',
      format: 'csv',
      range: RANGE(),
      filters: filters(),
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const noCosts = await createUserContext(prisma, {
      isSuperAdmin: false,
      permissions: ['reports.purchases.view', 'reports.export'],
      storeIds: [storeId],
    });
    await expect(enqueueExport(noCosts, {
      slug: 'purchase-costs',
      format: 'csv',
      range: RANGE(),
      filters: filters(),
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const noMovements = await createUserContext(prisma, {
      isSuperAdmin: false,
      permissions: ['reports.inventory.view', 'reports.export'],
      storeIds: [storeId],
    });
    await expect(enqueueExport(noMovements, {
      slug: 'stock-movement',
      format: 'csv',
      range: RANGE(),
      filters: filters(),
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('queues a large export, builds it, and keeps it private to its owner', async () => {
    const order = await makeOrder({ quantity: 1 });
    await advance(order.id, ['CONFIRMED', 'DISPATCHED', 'DELIVERED']);

    const queued = await enqueueExport(admin, {
      slug: 'profit-and-loss',
      format: 'xlsx',
      range: RANGE(),
      filters: filters(),
    });
    expect(queued.token).toBeTruthy();
    // Enqueuing kicks the worker, so by the time the action returns the file is
    // normally already built; draining again is a no-op rather than a duplicate.
    await processQueue();
    expect(await prisma.reportExport.count({ where: { token: queued.token } })).toBe(1);
    const job = await prisma.reportExport.findUniqueOrThrow({ where: { token: queued.token } });
    expect(job.status).toBe('READY');
    expect(job.rowCount).toBe(1);
    expect(job.byteSize).toBeGreaterThan(800);

    // The owner gets a notification pointing at the download.
    const note = await prisma.notification.findFirst({ where: { code: 'REPORT_EXPORT_READY' } });
    expect(note).toBeTruthy();

    const file = await getExportForDownload(admin, queued.token);
    expect(file.format).toBe('xlsx');
    expect(file.content[0]).toBe(0x50);

    // Someone else cannot download it, even with the token.
    const stranger = await createUserContext(prisma, { isSuperAdmin: false, permissions: ['reports.export', 'reports.sales.view'], storeIds: [storeId] });
    await expect(getExportForDownload(stranger, queued.token)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('rechecks export, cost, and movement permissions when a ready file is downloaded', async () => {
    const profitJob = await enqueueExport(admin, {
      slug: 'profit-and-loss',
      format: 'csv',
      range: RANGE(),
      filters: filters(),
    });
    await processQueue();
    // A store-scoped user with the family key but not the export key.
    const restricted = (storePermissions: string[]) => ({
      ...admin,
      isSuperAdmin: false,
      globalPermissions: new Set<PermissionKey>(),
      storeRoles: [{ storeId, roleId: admin.__roleId, roleName: 'Restricted', permissions: new Set(storePermissions as PermissionKey[]) }],
      activeStoreId: storeId,
    });
    const noExport = restricted(['reports.profit']);
    await expect(getExportForDownload(noExport, profitJob.token)).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const costJob = await enqueueExport(admin, {
      slug: 'purchase-costs',
      format: 'csv',
      range: RANGE(),
      filters: filters(),
    });
    await processQueue();
    const noCosts = restricted(['reports.export', 'reports.sales.view']);
    await expect(getExportForDownload(noCosts, costJob.token)).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const movementJob = await enqueueExport(admin, {
      slug: 'stock-movement',
      format: 'csv',
      range: RANGE(),
      filters: filters(),
    });
    await processQueue();
    await expect(getExportForDownload(noCosts, movementJob.token)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
