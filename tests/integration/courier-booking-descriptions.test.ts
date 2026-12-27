import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { createOrder } from '@/features/orders/server';
import { bookConsignment, bookConsignmentsBulk } from '@/features/courier/server';

/*
 * End-to-end booking payloads (demo courier, development only): the single
 * and bulk paths must send the SAME bracketed-SKU note and SKU/price item
 * description built from the historical line snapshots, and the fully
 * formatted note is length-validated before anything is sent.
 */
let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let blackStockItemId: string;
let whiteStockItemId: string;

const env = process.env as Record<string, string | undefined>;
const originalNodeEnv = process.env.NODE_ENV;

async function makeBookableOrder(courierNote: string | null = 'Leave at gate.') {
  const order = await createOrder(admin, {
    storeId,
    channel: 'FACEBOOK',
    orderDate: '',
    customerId: null,
    customerName: unique('Booking Buyer'),
    customerPhone: '01712345678',
    customerAltPhone: null,
    saveCustomer: false,
    internalNote: null,
    deliveryAddress: '14 Booking Lane',
    deliveryDistrict: 'Bogura',
    deliveryUpazila: 'Sadar',
    deliveryNote: null,
    courierNote,
    lines: [
      { stockItemId: blackStockItemId, quantity: 2, unitPrice: '1200.00', discountType: null, discountValue: null },
      { stockItemId: whiteStockItemId, quantity: 1, unitPrice: '1500.00', discountType: null, discountValue: null },
    ],
    deliveryCharge: '60.00',
    orderDiscountType: null,
    orderDiscountValue: null,
    amountPaid: null,
    idempotencyKey: unique('booking-desc-order'),
  });
  await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });
  return order;
}

const bookInput = (orderId: string) => ({
  orderId,
  recipientName: 'Test Receiver',
  recipientPhone: '01712345678',
  recipientAddress: '14 Courier Lane, Bogura',
  codAmount: '3960.00',
  note: null,
  consignmentId: unique('DEMO-C'),
});

async function sentPayload(orderId: string) {
  const attempt = await prisma.courierBookingAttempt.findFirstOrThrow({
    where: { orderId },
    orderBy: { createdAt: 'desc' },
  });
  return attempt.requestPayload as { note: string | null; itemDescription: string };
}

const EXPECTED_NOTE = '[TS-02-BLACK-39] [TS-02-BLACK-39] [TS-03-WHITE-40] Leave at gate.';
const EXPECTED_DESCRIPTION = 'TS-02-BLACK-39 1,200৳ × 2 = 2,400৳, TS-03-WHITE-40 1,500৳ × 1 = 1,500৳';

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  env.NODE_ENV = 'development'; // the demo courier only runs in development builds
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  const category = await createCategory(prisma);
  const colour = await createAttribute(prisma, 'Colour', ['Black', 'White']);
  const { id: productId } = await createProduct(admin, {
    title: unique('Booking tee'),
    baseSku: unique('BKTS').toUpperCase(),
    productType: 'VARIANT',
    categoryId: category.id,
    brandId: null,
    description: null,
    sellingPrice: '1200.00',
    discountPrice: null,
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [colour.id],
    variants: [
      { sku: 'TS-02-BLACK-39', label: null, attributeValueIds: { [colour.id]: colour.values[0]!.id }, sellingPrice: '1200.00', cost: '600.00', isActive: true },
      { sku: 'TS-03-WHITE-40', label: null, attributeValueIds: { [colour.id]: colour.values[1]!.id }, sellingPrice: '1500.00', cost: '700.00', isActive: true },
    ],
  });
  const stockItems = await prisma.stockItem.findMany({
    where: { productId },
    include: { variant: { select: { sku: true } } },
  });
  blackStockItemId = stockItems.find((item) => item.variant?.sku === 'TS-02-BLACK-39')!.id;
  whiteStockItemId = stockItems.find((item) => item.variant?.sku === 'TS-03-WHITE-40')!.id;
  await seedStockIn(prisma, { storeId, stockItemId: blackStockItemId, quantity: 50, actorName: admin.name });
  await seedStockIn(prisma, { storeId, stockItemId: whiteStockItemId, quantity: 50, actorName: admin.name });
});

afterEach(() => {
  env.NODE_ENV = originalNodeEnv;
});

describe('courier booking descriptions (final payload)', () => {
  it('single booking sends bracketed SKUs per unit plus the order note, and the SKU/price description', async () => {
    const order = await makeBookableOrder();
    await bookConsignment(admin, bookInput(order.id));
    const payload = await sentPayload(order.id);
    expect(payload.note).toBe(EXPECTED_NOTE);
    expect(payload.itemDescription).toBe(EXPECTED_DESCRIPTION);
    expect(payload.itemDescription.length).toBeLessThanOrEqual(255);
  });

  it('bulk booking sends the identical note and description format', async () => {
    const order = await makeBookableOrder();
    const result = await bookConsignmentsBulk(admin, [order.id], undefined, { [order.id]: unique('DEMO-B') });
    expect(result.updated).toHaveLength(1);
    expect(result.unknown).toHaveLength(0);
    const payload = await sentPayload(order.id);
    expect(payload.note).toBe(EXPECTED_NOTE);
    expect(payload.itemDescription).toBe(EXPECTED_DESCRIPTION);
  });

  it('rejects a fully formatted note over the provider limit and sends nothing', async () => {
    const order = await makeBookableOrder('N'.repeat(480));
    await expect(bookConsignment(admin, bookInput(order.id))).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await prisma.courierBookingAttempt.count({ where: { orderId: order.id } })).toBe(0);
    expect(await prisma.courierConsignment.count({ where: { orderId: order.id } })).toBe(0);
  });
});
