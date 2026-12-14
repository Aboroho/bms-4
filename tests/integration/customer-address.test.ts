import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/service';
import { applyMovements } from '@/features/inventory/service';
import { withTransaction } from '@/lib/db-utils';
import { createOrder, updateOrder } from '@/features/orders/service';

/**
 * The delivery district/upazila is captured for the courier on the order, but it
 * is also the customer's address — the thing the next order starts from. These
 * tests pin the write-back rules so a correction is remembered and history is
 * never rewritten.
 */
let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;

async function makeProduct(title: string): Promise<string> {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title,
    baseSku: unique('ADR').toUpperCase(),
    productType: 'REGULAR',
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
    variants: [],
  });
  // Orders reserve stock items, not products.
  return (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
}

/** Opening stock is an On-hand ledger row (policy §9), never a fixed column. */
async function stockIn(quantity: number) {
  await withTransaction(async (tx) => {
    await applyMovements(tx, [{
      stockItemId,
      sourceBucket: 'NULL',
      destinationBucket: 'ON_HAND',
      destinationStoreId: storeId,
      quantity,
      type: 'PURCHASE_RECEIPT',
      referenceType: 'PURCHASE',
      referenceId: unique('opening'),
      reason: 'Opening stock for a test',
    }], { actorId: admin.id, actorName: admin.name });
  });
}

const baseOrder = () => ({
  storeId,
  channel: 'FACEBOOK' as const,
  orderDate: '',
  customerId: null as string | null,
  customerName: unique('Buyer'),
  customerPhone: '01712345678',
  customerAltPhone: null,
  saveCustomer: true,
  internalNote: null,
  deliveryAddress: '12 Test Road',
  deliveryDistrict: 'Bogura',
  deliveryUpazila: 'Bogura Sadar',
  deliveryNote: null,
  lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null as null, discountValue: null as null }],
  deliveryCharge: '60.00',
  orderDiscountType: null as null,
  orderDiscountValue: null as null,
  amountPaid: null as null,
  idempotencyKey: unique('order-create'),
});

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isAdministrator: true });
  const store = await createStore(prisma);
  storeId = store.id;
  stockItemId = await makeProduct(unique('Address item'));
  await stockIn(10);
});

describe('customer address capture during order entry', () => {
  it('saves the district and upazila on a new customer profile', async () => {
    const { id } = await createOrder(admin, baseOrder());
    const order = await prisma.order.findUniqueOrThrow({ where: { id }, select: { customerId: true, deliveryDistrict: true, deliveryUpazila: true } });
    expect(order.customerId).toBeTruthy();
    const address = await prisma.customerAddress.findFirstOrThrow({ where: { customerId: order.customerId! } });
    expect(address.district).toBe('Bogura');
    expect(address.upazila).toBe('Bogura Sadar');
    expect(address.isDefault).toBe(true);
  });

  it('refills district and upazila when the same customer orders again', async () => {
    const first = await createOrder(admin, baseOrder());
    const customerId = (await prisma.order.findUniqueOrThrow({ where: { id: first.id }, select: { customerId: true } })).customerId!;

    // The panel reads the profile's default address, which is what a returning
    // customer starts from.
    const address = await prisma.customerAddress.findFirstOrThrow({ where: { customerId, isDefault: true } });
    expect(address.district).toBe('Bogura');
    expect(address.upazila).toBe('Bogura Sadar');
  });

  it('writes a corrected upazila back to the profile', async () => {
    const first = await createOrder(admin, baseOrder());
    const customerId = (await prisma.order.findUniqueOrThrow({ where: { id: first.id }, select: { customerId: true } })).customerId!;

    const second = await createOrder(admin, { ...baseOrder(), customerId, deliveryUpazila: 'Sherpur' });
    expect(second.id).toBeTruthy();

    const address = await prisma.customerAddress.findFirstOrThrow({ where: { customerId, isDefault: true } });
    expect(address.upazila).toBe('Sherpur');
    // Correcting a thana must not duplicate the address.
    expect(await prisma.customerAddress.count({ where: { customerId } })).toBe(1);
  });

  it('drops an upazila that does not belong to the chosen district', async () => {
    const { id } = await createOrder(admin, { ...baseOrder(), deliveryDistrict: 'Dhaka', deliveryUpazila: 'Sherpur' });
    const order = await prisma.order.findUniqueOrThrow({ where: { id }, select: { deliveryDistrict: true, deliveryUpazila: true } });
    expect(order.deliveryDistrict).toBe('Dhaka');
    expect(order.deliveryUpazila).toBeNull();
  });

  it('stores the official district spelling when an old one is typed', async () => {
    const { id } = await createOrder(admin, { ...baseOrder(), deliveryDistrict: 'Bogra', deliveryUpazila: 'Bogura Sadar' });
    const order = await prisma.order.findUniqueOrThrow({ where: { id }, select: { deliveryDistrict: true } });
    expect(order.deliveryDistrict).toBe('Bogura');
  });

  it('keeps a second address instead of overwriting the first', async () => {
    const first = await createOrder(admin, baseOrder());
    const customerId = (await prisma.order.findUniqueOrThrow({ where: { id: first.id }, select: { customerId: true } })).customerId!;

    await createOrder(admin, { ...baseOrder(), customerId, deliveryAddress: '99 Office Tower', deliveryDistrict: 'Dhaka', deliveryUpazila: 'Gulshan' });

    const addresses = await prisma.customerAddress.findMany({ where: { customerId }, orderBy: { createdAt: 'asc' } });
    expect(addresses).toHaveLength(2);
    expect(addresses.find((entry) => entry.isDefault)?.addressLine).toBe('99 Office Tower');
    // The old address survives with its own district for delivery history.
    expect(addresses.some((entry) => entry.addressLine === '12 Test Road' && entry.district === 'Bogura')).toBe(true);
  });

  it('follows an address corrected while editing the order', async () => {
    const { id } = await createOrder(admin, baseOrder());
    const created = await prisma.order.findUniqueOrThrow({ where: { id }, select: { customerId: true, version: true } });
    const customerId = created.customerId!;

    const edit = baseOrder();
    await updateOrder(admin, {
      orderId: id,
      expectedVersion: created.version,
      deliveryAddress: edit.deliveryAddress,
      deliveryDistrict: edit.deliveryDistrict,
      deliveryUpazila: 'Shibganj',
      deliveryNote: null,
      customerName: edit.customerName,
      customerPhone: edit.customerPhone,
      customerAltPhone: null,
      internalNote: null,
      lines: edit.lines,
      deliveryCharge: edit.deliveryCharge,
      orderDiscountType: null,
      orderDiscountValue: null,
      reason: 'correcting the thana',
      idempotencyKey: unique('order-edit'),
    });

    const address = await prisma.customerAddress.findFirstOrThrow({ where: { customerId, isDefault: true } });
    expect(address.upazila).toBe('Shibganj');
    expect(await prisma.customerAddress.count({ where: { customerId } })).toBe(1);
  });
});
