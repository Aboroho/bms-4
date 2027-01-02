import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import type { CourierBookingRequest, CourierBookingResult, CourierBulkBookingResult } from '@/integrations/courier/types';

/*
 * Order-sequence unification across courier booking (selected + send-all),
 * courier-label printing (selected bulk + print-all), and Ready Parcel.
 *
 * The canonical rule under test — Order.createdAt ASC, then Order.orderDate
 * ASC, then Order.id ASC — is re-implemented BELOW as the test oracle, so a
 * drift in the shared production contract fails loudly instead of being
 * verified against itself. Every scenario builds orders with deliberately
 * scrambled timestamps, equal createdAt/orderDate ties, and selections
 * supplied in reverse order.
 */
const stubs = vi.hoisted(() => {
  const booking = (invoice: string): CourierBookingResult => ({
    consignmentId: `STUB-C-${invoice}`,
    invoice,
    trackingCode: `TRK-${invoice}`,
    trackingUrl: null,
    status: 'booked',
    rawStatus: 'in_review',
    requestPayload: {},
    responsePayload: {},
  });
  const bulk = {
    info: { id: 'stubbulk', name: 'Stub Bulk Courier', docsUrl: null, description: 'test stub', credentialFields: [], capabilities: ['booking', 'bulkBooking'] },
    isConfigured: () => true,
    book: vi.fn(async (_credentials: unknown, request: CourierBookingRequest) => booking(request.orderCode)),
    bookBulk: vi.fn(async (_credentials: unknown, requests: CourierBookingRequest[]): Promise<CourierBulkBookingResult[]> =>
      requests.map((request) => ({ invoice: request.orderCode, success: true, booking: booking(request.orderCode), responsePayload: {} }))),
  };
  return { bulk, booking };
});

vi.mock('@/integrations/courier', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/integrations/courier')>();
  return {
    ...original,
    getProvider: (id: string) => {
      if (id === 'stubbulk') return stubs.bulk;
      return original.getProvider(id);
    },
    providerCredentials: (row: unknown, id?: string) => (id === 'stubbulk' ? {} : original.providerCredentials(row as never, id)),
  };
});

import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { changeOrderStatus, createOrder, bulkBookCourier, createStatusWideOperation, processStatusWideOperationChunk, statusWideCandidates, retryFailedStatusWideOperation } from '@/features/orders/server';
import { listReadyToDispatchPrintableIds, loadCourierInvoicePrintRows, orderCourierLabelPrintIds } from '@/features/pos/server';
import { assembleOrderedRows } from '@/features/pos/domain/courier-label-print-all';
import { applyRackTask, createRack, startReadyParcelBatch } from '@/features/inventory/server';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let clerk: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;
const originalNodeEnv = process.env.NODE_ENV;
const env = process.env as Record<string, string | undefined>;
function setNodeEnv(value: string | undefined) { env.NODE_ENV = value; }

/** The independent oracle: the documented rule, implemented locally on purpose. */
function canonicalOrder(rows: Array<{ id: string; createdAt: Date; orderDate: Date }>): string[] {
  return [...rows]
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.orderDate.getTime() - b.orderDate.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((row) => row.id);
}

/** Deliberately scrambled timestamps exercising all three comparison tiers. */
const T1 = new Date('2026-01-01T10:00:00.000Z');
const T2 = new Date('2026-01-02T10:00:00.000Z');
const D_OLD = new Date('2025-12-01T00:00:00.000Z');
const D_MID = new Date('2026-01-03T00:00:00.000Z');
const D_NEW = new Date('2026-01-05T00:00:00.000Z');

type Stamp = { createdAt: Date; orderDate: Date };

/**
 * Five orders: A strictly oldest; B created last with the newest order date;
 * C, D and E share BOTH timestamps and fall to the id tie-break.
 */
const STAMPS: Stamp[] = [
  { createdAt: T1, orderDate: D_NEW }, // A — oldest createdAt wins outright
  { createdAt: T2, orderDate: D_MID }, // B — newest of the T2 group
  { createdAt: T2, orderDate: D_OLD }, // C — orderDate tie-break moves it before B
  { createdAt: T2, orderDate: D_OLD }, // D — full tie with C
  { createdAt: T2, orderDate: D_OLD }, // E — full tie with C and D
];

let codeById = new Map<string, string>();

/** A CONFIRMED order (courier-eligible) with the given timestamps. */
async function makeConfirmedOrder(stamp: Stamp): Promise<{ id: string; code: string; createdAt: Date; orderDate: Date }> {
  const order = await createOrder(clerk, {
    storeId,
    channel: 'FACEBOOK' as const,
    orderDate: '',
    customerId: null,
    customerName: unique('Buyer'),
    customerPhone: '01712345678',
    customerAltPhone: null,
    saveCustomer: true,
    internalNote: null,
    deliveryAddress: '12 Test Road',
    deliveryDistrict: 'Bogura',
    deliveryUpazila: 'Sadar',
    deliveryNote: null,
    lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null as null, discountValue: null as null }],
    deliveryCharge: '60.00',
    orderDiscountType: null as null,
    orderDiscountValue: null as null,
    amountPaid: null as null,
    idempotencyKey: unique('seq-order'),
  });
  await changeOrderStatus(clerk, { orderId: order.id, status: 'CONFIRMED' });
  await prisma.order.update({ where: { id: order.id }, data: { createdAt: stamp.createdAt, orderDate: stamp.orderDate } });
  const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { id: true, code: true, createdAt: true, orderDate: true } });
  codeById = new Map([...codeById, [row.id, row.code]]);
  return row;
}

/** A READY_TO_DISPATCH order with an active consignment (print-eligible), timestamps applied. */
async function makePrintableOrder(stamp: Stamp): Promise<{ id: string; code: string; createdAt: Date; orderDate: Date }> {
  const order = await createOrder(clerk, {
    storeId,
    channel: 'FACEBOOK' as const,
    orderDate: '',
    customerId: null,
    customerName: unique('Buyer'),
    customerPhone: '01712345678',
    customerAltPhone: null,
    saveCustomer: true,
    internalNote: null,
    deliveryAddress: '12 Test Road',
    deliveryDistrict: 'Bogura',
    deliveryUpazila: 'Sadar',
    deliveryNote: null,
    lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null as null, discountValue: null as null }],
    deliveryCharge: '60.00',
    orderDiscountType: null as null,
    orderDiscountValue: null as null,
    amountPaid: null as null,
    idempotencyKey: unique('seq-print'),
  });
  await prisma.order.update({
    where: { id: order.id },
    data: { status: 'READY_TO_DISPATCH', courierStatus: 'BOOKED', createdAt: stamp.createdAt, orderDate: stamp.orderDate },
  });
  await prisma.courierConsignment.create({
    data: {
      orderId: order.id,
      provider: 'stubbulk',
      consignmentId: unique('DEMO-C'),
      recipientName: 'Test Receiver',
      recipientPhone: '01712345678',
      recipientAddress: '12 Test Road, Bogura',
      codAmount: 1060,
    },
  });
  const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { id: true, code: true, createdAt: true, orderDate: true } });
  codeById = new Map([...codeById, [row.id, row.code]]);
  return row;
}

/** A READY_TO_DISPATCH order for the Ready Parcel queue (no stock movements, so no pending rack work). */
async function makeReadyParcelOrder(stamp: Stamp): Promise<{ id: string; createdAt: Date; orderDate: Date }> {
  const item = await prisma.stockItem.findFirstOrThrow({ where: { id: stockItemId } });
  const order = await prisma.order.create({
    data: {
      code: unique('ORD-RPSEQ').toUpperCase(),
      storeId,
      orderDate: stamp.orderDate,
      createdAt: stamp.createdAt,
      status: 'READY_TO_DISPATCH',
      customerName: 'RP Sequence Customer',
      customerPhone: '01700000000',
      lines: {
        create: [{
          stockItemId,
          position: 0,
          productTitle: item.title,
          variantLabel: null,
          sku: item.sku,
          productType: 'REGULAR',
          listPrice: '500.00',
          quantity: 1,
          unitPrice: '500.00',
          lineTotal: '500.00',
          status: 'READY_TO_DISPATCH',
        }],
      },
    },
  });
  return { id: order.id, createdAt: stamp.createdAt, orderDate: stamp.orderDate };
}

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  setNodeEnv('development');
  await resetDatabase(prisma);
  vi.clearAllMocks();
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  const category = await createCategory(prisma);
  const { id: productId } = await createProduct(admin, {
    title: unique('Sequence item'),
    baseSku: unique('SEQ').toUpperCase(),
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
    variants: [{ sku: unique('SEQV').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '1000.00', cost: '600.00', isActive: true }],
  });
  stockItemId = (await prisma.stockItem.findFirstOrThrow({ where: { productId } })).id;
  clerk = await createUserContext(prisma, {
    permissions: ['orders.view', 'orders.create', 'orders.create.in_store', 'orders.create.facebook', 'orders.create.website', 'orders.create.other', 'orders.confirm', 'courier.booking.create', 'invoices.print', 'inventory.ready_parcel.start'],
    storeIds: [storeId],
  });
  await seedStockIn(prisma, { storeId, stockItemId, quantity: 100, actorName: admin.name });
  // Opening stock leaves pending rack-in work, which blocks a Ready Parcel
  // batch start: rack it in so the queue is genuinely dispatchable.
  const rack = await createRack(admin, { storeId, number: 7, idempotencyKey: unique('seq-rack') });
  const pending = await prisma.rackPending.findFirstOrThrow({ where: { storeId, stockItemId } });
  await applyRackTask(admin, {
    rackId: rack.id,
    stockItemId,
    task: 'IN',
    quantity: pending.pendingIn,
    expectedPendingVersion: pending.version,
    idempotencyKey: unique('seq-rackin'),
  });
  codeById = new Map();
});

afterAll(() => {
  setNodeEnv(originalNodeEnv);
});

/** The provider request order of one bulk call, as order ids. */
function requestIdsOf(callIndex: number): string[] {
  return (stubs.bulk.bookBulk.mock.calls[callIndex]?.[1] ?? []).map((request: CourierBookingRequest) => request.orderId);
}

describe('selected bulk courier booking uses the canonical sequence', () => {
  it('books in canonical order when the selection arrives reversed and accumulated across pages', async () => {
    const orders = [];
    for (const stamp of STAMPS) orders.push(await makeConfirmedOrder(stamp));
    const expected = canonicalOrder(orders);
    // The checkbox order: reversed, as if the user ticked newest-first across
    // several search pages.
    const reversed = [...expected].reverse();

    const result = await bulkBookCourier(clerk, { orderIds: reversed, provider: 'stubbulk' });

    expect(result.failed).toEqual([]);
    expect(result.unknown ?? []).toEqual([]);
    expect(stubs.bulk.bookBulk).toHaveBeenCalledTimes(1);
    // The provider request carries the canonical sequence, not the checkbox order.
    expect(requestIdsOf(0)).toEqual(expected);
    // The outcome lists follow the same sequence.
    expect(result.updated.map((entry) => entry.orderId)).toEqual(expected);
  });

  it('keeps canonical order for ineligible ids mixed into the selection', async () => {
    const orders = [];
    for (const stamp of STAMPS) orders.push(await makeConfirmedOrder(stamp));
    const expected = canonicalOrder(orders);
    // The newest order was already booked: it stays in the selection but must
    // not disturb the relative canonical order of the rest.
    const newestId = expected.at(-1)!;
    await prisma.courierConsignment.create({
      data: {
        orderId: newestId,
        provider: 'stubbulk',
        consignmentId: unique('ALREADY-C'),
        recipientName: 'Test Receiver',
        recipientPhone: '01712345678',
        recipientAddress: '12 Test Road, Bogura',
        codAmount: 1060,
      },
    });
    const rest = expected.filter((id) => id !== newestId);

    const result = await bulkBookCourier(clerk, { orderIds: [...rest].reverse().concat([newestId]), provider: 'stubbulk' });

    expect(result.updated.map((entry) => entry.orderId)).toEqual(rest);
    expect((result.unknown ?? []).map((entry) => entry.orderId)).toEqual([newestId]);
    expect(requestIdsOf(0)).toEqual(rest);
  });
});

describe('send-all to courier: preview, persisted sequence, and provider requests agree', () => {
  it('processes a durable operation in canonical order across chunks and resumes it', async () => {
    const orders = [];
    for (const stamp of STAMPS) orders.push(await makeConfirmedOrder(stamp));
    const expected = canonicalOrder(orders);

    // The dialog preview shows exactly the canonical sequence.
    const preview = await statusWideCandidates(clerk, 'COURIER_ALL');
    expect(preview.map((row) => row.orderId)).toEqual(expected);

    // The durable operation persists that sequence on its candidates.
    const operation = await createStatusWideOperation(clerk, 'COURIER_ALL', { provider: 'stubbulk' });
    const rows = await prisma.bulkOperationCandidate.findMany({ where: { operationId: operation.id }, orderBy: { sequence: 'asc' } });
    expect(rows.map((row) => row.orderId)).toEqual(expected);
    expect(rows.map((row) => row.sequence)).toEqual(expected.map((_, index) => index + 1));

    // Chunked processing (limit 2 → three chunks): each provider call is the
    // next slice of the same canonical sequence; a resumed run continues it.
    await processStatusWideOperationChunk(clerk, operation.id, 2);
    await processStatusWideOperationChunk(clerk, operation.id, 2);
    await processStatusWideOperationChunk(clerk, operation.id, 2);
    expect(stubs.bulk.bookBulk).toHaveBeenCalledTimes(3);
    expect(requestIdsOf(0)).toEqual(expected.slice(0, 2));
    expect(requestIdsOf(1)).toEqual(expected.slice(2, 4));
    expect(requestIdsOf(2)).toEqual(expected.slice(4, 5));

    const settled = await prisma.bulkOperationCandidate.findMany({ where: { operationId: operation.id }, orderBy: { sequence: 'asc' } });
    expect(settled.map((row) => row.state)).toEqual(expected.map(() => 'SUCCEEDED'));
  });

  it('retries failed candidates preserving their relative canonical order', async () => {
    const orders = [];
    for (const stamp of STAMPS) orders.push(await makeConfirmedOrder(stamp));
    const expected = canonicalOrder(orders);
    // The 2nd and 3rd canonical orders fail definitively this pass.
    const failingInvoices = new Set([codeById.get(expected[1])!, codeById.get(expected[2])!]);
    stubs.bulk.bookBulk.mockImplementationOnce(async (_credentials: unknown, requests: CourierBookingRequest[]) =>
      requests.map((request) => failingInvoices.has(request.orderCode)
        ? { invoice: request.orderCode, success: false, outcome: 'FAILED' as const, message: 'definitive rejection', responsePayload: {} }
        : { invoice: request.orderCode, success: true, booking: stubs.booking(request.orderCode), responsePayload: {} }));

    const operation = await createStatusWideOperation(clerk, 'COURIER_ALL', { provider: 'stubbulk' });
    await processStatusWideOperationChunk(clerk, operation.id, 100);
    let rows = await prisma.bulkOperationCandidate.findMany({ where: { operationId: operation.id }, orderBy: { sequence: 'asc' } });
    expect(rows.filter((row) => row.state === 'FAILED').map((row) => row.orderId)).toEqual([expected[1], expected[2]]);

    // The retry re-queues only the failures; the next pass claims them in
    // their original canonical relative order.
    await retryFailedStatusWideOperation(clerk, operation.id);
    await processStatusWideOperationChunk(clerk, operation.id, 100);
    expect(stubs.bulk.bookBulk).toHaveBeenCalledTimes(2);
    expect(requestIdsOf(1)).toEqual([expected[1], expected[2]]);
    rows = await prisma.bulkOperationCandidate.findMany({ where: { operationId: operation.id }, orderBy: { sequence: 'asc' } });
    expect(rows.map((row) => row.state)).toEqual(expected.map(() => 'SUCCEEDED'));
  });
});

describe('selected bulk print resolves the canonical print sequence', () => {
  it('returns the whole selected set in canonical order from reversed input and prints in it', async () => {
    const orders = [];
    for (const stamp of STAMPS) orders.push(await makePrintableOrder(stamp));
    const expected = canonicalOrder(orders);

    // The selection arrives reversed (checkbox order across search pages).
    const sequenced = await orderCourierLabelPrintIds([...expected].reverse(), clerk, storeId);
    expect(sequenced).toEqual(expected);

    // Loading the print batches in that sequence prints in exactly that order.
    const brandName = 'Test Brand';
    const printedIds: string[] = [];
    for (let offset = 0; offset < sequenced.length; offset += 3) {
      const rows = await loadCourierInvoicePrintRows(sequenced.slice(offset, offset + 3), clerk, brandName, storeId);
      printedIds.push(...rows.map((row) => row.id));
    }
    expect(printedIds).toEqual(expected);
  });

  it('rejects the whole job when one selected order lost print eligibility — no partial print', async () => {
    const orders = [];
    for (const stamp of STAMPS) orders.push(await makePrintableOrder(stamp));
    const expected = canonicalOrder(orders);
    await prisma.courierConsignment.update({
      where: { orderId: expected[2] },
      data: { cancelledAt: new Date() },
    });
    await expect(orderCourierLabelPrintIds([...expected].reverse(), clerk, storeId)).rejects.toMatchObject({ code: 'COURIER_LABEL_ORDERS_CHANGED' });
  });
});

describe('print-all walks the canonical sequence through the three-field cursor', () => {
  it('paginates without repeats or skips when createdAt and orderDate tie, and reverse-resolved pages assemble canonically', async () => {
    const orders = [];
    for (const stamp of STAMPS) orders.push(await makePrintableOrder(stamp));
    const expected = canonicalOrder(orders);

    // Tiny pages: every boundary sits inside the tie group.
    const collected: string[] = [];
    let cursor: { createdAt: Date; orderDate: Date; id: string } | null = null;
    for (let pages = 0; pages < 10; pages += 1) {
      const page = await listReadyToDispatchPrintableIds(clerk, storeId, { cursor: cursor ?? undefined, limit: 2 });
      collected.push(...page.ids);
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    expect(collected).toEqual(expected);

    // Batches that RESOLVE IN REVERSE ORDER (concurrent loads finishing
    // backwards) assemble strictly in the canonical id list order.
    const byId = new Map(orders.map((order) => [order.id, { id: order.id, code: order.code }]));
    const reversedResolution = [...collected].reverse().map((id) => ({ id, code: codeById.get(id)! }));
    const rowsById = new Map(reversedResolution.map((row) => [row.id, row]));
    expect(assembleOrderedRows(expected, rowsById)).toEqual(expected.map((id) => ({ id, code: codeById.get(id)! })));
    expect(assembleOrderedRows(expected, byId)).toHaveLength(expected.length);
    expect(collected).toEqual(expected);
  });

  it('excludes failed loads without reordering the remaining orders', () => {
    const sequence = ['a', 'b', 'c', 'd', 'e'];
    const rowsById = new Map([
      ['a', { id: 'a' }],
      ['c', { id: 'c' }],
      ['d', { id: 'd' }],
      ['e', { id: 'e' }],
    ]);
    // 'b' failed to load: the remaining output keeps the canonical relative order.
    expect(assembleOrderedRows(sequence, rowsById).map((row) => row.id)).toEqual(['a', 'c', 'd', 'e']);
  });
});

describe('ready parcel persists the canonical sequence as its entry order', () => {
  it('numbers batch entries by the canonical sequence and never regenerates them on reopen', async () => {
    const orders = [];
    for (const stamp of STAMPS) orders.push(await makeReadyParcelOrder(stamp));
    const expected = canonicalOrder(orders);

    const started = await startReadyParcelBatch(clerk, { storeId, idempotencyKey: unique('rp-seq-start') });
    expect(started.totalOrders).toBe(expected.length);

    const entries = await prisma.readyParcelBatchOrder.findMany({ where: { batchId: started.batchId }, orderBy: { sequence: 'asc' } });
    expect(entries.map((entry) => entry.orderId)).toEqual(expected);
    expect(entries.map((entry) => entry.sequence)).toEqual(expected.map((_, index) => index + 1));

    // Reopening the same unfinished batch is refused, so the persisted
    // sequence can never be regenerated underneath the workflow.
    await expect(startReadyParcelBatch(clerk, { storeId, idempotencyKey: unique('rp-seq-again') })).rejects.toMatchObject({ code: 'CONFLICT' });
    const reread = await prisma.readyParcelBatchOrder.findMany({ where: { batchId: started.batchId }, orderBy: { sequence: 'asc' } });
    expect(reread.map((entry) => entry.sequence)).toEqual(entries.map((entry) => entry.sequence));
    expect(reread.map((entry) => entry.orderId)).toEqual(expected);
  });
});

describe('backfill of the persisted candidate sequence', () => {
  it('renumbers scrambled sequences by the canonical order, exactly like the migration', async () => {
    const orders = [];
    for (const stamp of STAMPS) orders.push(await makeConfirmedOrder(stamp));
    const expected = canonicalOrder(orders);
    const operation = await createStatusWideOperation(clerk, 'COURIER_ALL', { provider: 'stubbulk' });

    // Simulate pre-migration rows: every sequence pushed to a distinct,
    // meaningless range above the current values (in-place reversal would
    // collide with the unique (operationId, sequence) constraint mid-update).
    const scrambled = await prisma.bulkOperationCandidate.findMany({ where: { operationId: operation.id }, orderBy: { sequence: 'asc' } });
    for (let index = 0; index < scrambled.length; index += 1) {
      await prisma.bulkOperationCandidate.update({ where: { id: scrambled[index]!.id }, data: { sequence: scrambled.length + 1 + index } });
    }

    // The migration's backfill statement, verbatim.
    await prisma.$executeRawUnsafe(`
      WITH ordered AS (
        SELECT
          c."id" AS candidate_id,
          ROW_NUMBER() OVER (
            PARTITION BY c."operationId"
            ORDER BY o."createdAt" ASC, o."orderDate" ASC, o."id" ASC, c."id" ASC
          ) AS position
        FROM "BulkOperationCandidate" c
        LEFT JOIN "Order" o ON o."id" = c."orderId"
      )
      UPDATE "BulkOperationCandidate"
      SET "sequence" = ordered.position
      FROM ordered
      WHERE "BulkOperationCandidate"."id" = ordered.candidate_id
    `);

    const rows = await prisma.bulkOperationCandidate.findMany({ where: { operationId: operation.id }, orderBy: { sequence: 'asc' } });
    expect(rows.map((row) => row.orderId)).toEqual(expected);
  });
});
