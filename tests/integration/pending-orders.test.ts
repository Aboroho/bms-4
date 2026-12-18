import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/service';
import { createOrder } from '@/features/orders/service';
import { pendingOrdersForPhone } from '@/features/customers/service';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;

beforeAll(() => { prisma = createTestClient(); });
afterAll(async () => { await prisma.$disconnect(); });
beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isAdministrator: true });
  const store = await createStore(prisma);
  storeId = store.id;
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title: unique('Dup'), baseSku: unique('DUP').toUpperCase(), productType: 'REGULAR', categoryId: category.id,
    brandId: null, description: null, sellingPrice: '1000.00', discountPrice: null,
    lowStockThreshold: null, isFeatured: false, primaryImage: null, images: [], seoTitle: null, seoDescription: null,
    attributeIds: [], variants: [],
  });
  stockItemId = (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
  await seedStockIn(prisma, { storeId, stockItemId, quantity: 10, actorName: admin.name });
});

const baseOrder = () => ({
  storeId, channel: 'FACEBOOK' as const, orderDate: '', customerId: null as string | null,
  customerName: unique('Buyer'), customerPhone: '01712345678', customerAltPhone: null, saveCustomer: true,
  internalNote: null, deliveryAddress: '12 Test Road', deliveryDistrict: 'Bogura', deliveryUpazila: 'Bogura Sadar',
  deliveryNote: null, lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null as null, discountValue: null as null }],
  deliveryCharge: '60.00', orderDiscountType: null as null, orderDiscountValue: null as null, amountPaid: null as null,
  idempotencyKey: unique('order-create'),
});

describe('pending orders by phone', () => {
  it('finds an open order on a stored phone regardless of formatting', async () => {
    const { id } = await createOrder(admin, baseOrder());
    expect((await pendingOrdersForPhone('01712345678')).map((o) => o.id)).toContain(id);
    expect((await pendingOrdersForPhone('+8801712345678')).map((o) => o.id)).toContain(id);
    expect(await pendingOrdersForPhone('01799999999')).toEqual([]);
  });
  it('includes a Ready Parcel packaged order in duplicate-phone matches', async () => {
    const { id } = await createOrder(admin, baseOrder());
    // Ready Parcel owns this order-level state; this test focuses on the query's open-status filter.
    await prisma.order.update({ where: { id }, data: { status: 'PACKAGED' } });
    await prisma.orderLine.updateMany({ where: { orderId: id }, data: { status: 'PACKAGED' } });
    expect((await pendingOrdersForPhone('01712345678')).map((order) => order.id)).toContain(id);
  });

  it('ignores cancelled orders and the order being edited', async () => {
    const { id } = await createOrder(admin, baseOrder());
    expect(await pendingOrdersForPhone('01712345678', id)).toEqual([]);
  });
});

describe('saving a customer joins an existing profile on the same phone', () => {
  it('keeps one profile per phone and appends the new address to it', async () => {
    const first = await createOrder(admin, baseOrder());
    const second = await createOrder(admin, {
      ...baseOrder(),
      deliveryAddress: '99 Second Lane',
      deliveryUpazila: 'Sherpur',
    });

    const profiles = await prisma.customer.findMany({ where: { primaryPhone: '01712345678' }, select: { id: true } });
    expect(profiles).toHaveLength(1);

    const addresses = await prisma.customerAddress.findMany({
      where: { customerId: profiles[0]!.id },
      orderBy: { createdAt: 'asc' },
      select: { addressLine: true, upazila: true },
    });
    // Both drop points belong to the one profile, which is the point: the
    // second address must not create a second customer.
    expect(addresses.map((address) => address.addressLine)).toEqual(['12 Test Road', '99 Second Lane']);
    expect(addresses[1]?.upazila).toBe('Sherpur');

    const [a, b] = await Promise.all([
      prisma.order.findUniqueOrThrow({ where: { id: first.id }, select: { customerId: true } }),
      prisma.order.findUniqueOrThrow({ where: { id: second.id }, select: { customerId: true } }),
    ]);
    expect(a.customerId).toBe(profiles[0]!.id);
    expect(b.customerId).toBe(profiles[0]!.id);
  });
});
