import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import {
  createCategory,
  createStore,
  createStoreDeliveryGroup,
  createUserContext,
  resetDatabase,
  stockIn as seedStockIn,
  unique,
} from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { createOrder, updateOrder } from '@/features/orders/server';
import {
  createStoreDeliveryGroup as createGroup,
  deleteStoreDeliveryGroup,
  moveStoreDeliveryGroup,
  updateStoreDefaultDeliveryCharge,
  updateStoreDeliveryGroup,
  getStoreDeliverySettings,
  listStoreDeliveryConfigs,
  quoteStoreDeliveryCharge,
} from '@/features/store-delivery/server';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let configurationManager: Awaited<ReturnType<typeof createUserContext>>;
let clerk: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;

async function makeProduct(title: string, price = '1000.00'): Promise<string> {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title,
    baseSku: unique('DLV').toUpperCase(),
    productType: 'VARIANT',
    categoryId: category.id,
    brandId: null,
    description: null,
    sellingPrice: price,
    discountPrice: null,
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [],
    variants: [{ sku: unique('VAR').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: price, cost: '600.00', isActive: true }],
  });
  return (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
}

const orderInput = (overrides: Record<string, unknown> = {}) => ({
  storeId,
  channel: 'FACEBOOK' as const,
  orderDate: '',
  customerId: null,
  customerName: unique('Buyer'),
  customerPhone: '01712345678',
  customerAltPhone: null,
  saveCustomer: false,
  internalNote: null,
  deliveryAddress: '12 Test Road',
  deliveryDistrict: 'Bogura',
  deliveryUpazila: null,
  deliveryNote: null,
  lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
  deliveryCharge: '60.00',
  orderDiscountType: null,
  orderDiscountValue: null,
  amountPaid: null,
  idempotencyKey: unique('order-create'),
  ...overrides,
});

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  configurationManager = await createUserContext(prisma, { permissions: ['store.delivery.manage'], storeIds: [storeId] });
  clerk = await createUserContext(prisma, {
    permissions: ['orders.view', 'orders.create', 'orders.create.in_store', 'orders.create.facebook', 'orders.create.website', 'orders.create.other', 'orders.edit'],
    storeIds: [storeId],
  });
  stockItemId = await makeProduct(unique('Delivery item'));
  await seedStockIn(prisma, { storeId, stockItemId, quantity: 10, actorName: admin.name });
});

describe('store delivery configuration commands', () => {
  it('saves the default charge, audits the change and refuses the write without store.delivery.manage', async () => {
    const result = await updateStoreDefaultDeliveryCharge(configurationManager, { storeId, defaultDeliveryCharge: '80.00' });
    expect(result).toMatchObject({ storeId, changed: true });
    expect((await prisma.store.findUniqueOrThrow({ where: { id: storeId } })).defaultDeliveryCharge.toFixed(2)).toBe('80.00');

    const audit = await prisma.activityLog.findFirstOrThrow({ where: { entityId: storeId, action: 'STORE_DELIVERY_DEFAULT_UPDATE' } });
    expect(audit.beforeData).toMatchObject({ defaultDeliveryCharge: '60' });
    expect(audit.afterData).toMatchObject({ defaultDeliveryCharge: '80' });

    await expect(updateStoreDefaultDeliveryCharge(clerk, { storeId, defaultDeliveryCharge: '90.00' }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await prisma.store.findUniqueOrThrow({ where: { id: storeId } })).defaultDeliveryCharge.toFixed(2)).toBe('80.00');
  });

  it('creates district groups and quotes the highest-priority match, then the default', async () => {
    await createGroup(configurationManager, { storeId, name: 'Bogura local', priority: 100, deliveryCharge: '40.00', districts: ['Bogura'] });
    await createGroup(configurationManager, { storeId, name: 'North', priority: 50, deliveryCharge: '90.00', districts: ['Rangpur', 'Dinajpur'] });

    await expect(quoteStoreDeliveryCharge(prisma, storeId, 'Bogura')).resolves.toMatchObject({ deliveryCharge: '40.00', source: 'GROUP', groupName: 'Bogura local' });
    await expect(quoteStoreDeliveryCharge(prisma, storeId, 'Dinajpur')).resolves.toMatchObject({ deliveryCharge: '90.00', groupName: 'North' });
    await expect(quoteStoreDeliveryCharge(prisma, storeId, 'Dhaka')).resolves.toMatchObject({ deliveryCharge: '60.00', source: 'DEFAULT' });

    const settings = await getStoreDeliverySettings(storeId);
    expect(settings?.groups.map((group) => group.name)).toEqual(['Bogura local', 'North']);
  });

  it('names the owning group when a district is assigned twice', async () => {
    await createGroup(configurationManager, { storeId, name: 'Bogura local', priority: 100, deliveryCharge: '40.00', districts: ['Bogura'] });
    await expect(createGroup(configurationManager, { storeId, name: 'Duplicate', priority: 10, deliveryCharge: '30.00', districts: ['bogura'] }))
      .rejects.toMatchObject({ code: 'VALIDATION', message: expect.stringContaining('Bogura local') });
    expect(await prisma.storeDeliveryChargeDistrict.count()).toBe(1);
  });

  it('rejects a duplicate name or priority and keeps the store configuration unchanged', async () => {
    await createGroup(configurationManager, { storeId, name: 'North', priority: 50, deliveryCharge: '90.00', districts: ['Rangpur'] });
    await expect(createGroup(configurationManager, { storeId, name: 'North', priority: 60, deliveryCharge: '70.00', districts: ['Dinajpur'] }))
      .rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(createGroup(configurationManager, { storeId, name: 'Other', priority: 50, deliveryCharge: '70.00', districts: ['Dinajpur'] }))
      .rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await prisma.storeDeliveryChargeGroup.count()).toBe(1);
  });

  it('reorders priorities without drag interaction and changes which group wins a district', async () => {
    const first = await createGroup(configurationManager, { storeId, name: 'First', priority: 100, deliveryCharge: '40.00', districts: ['Bogura'] });
    // A district can only belong to one group, so the reorder is observed on
    // priority order plus a second, different district.
    await createGroup(configurationManager, { storeId, name: 'Second', priority: 50, deliveryCharge: '70.00', districts: ['Rangpur'] });

    const moved = await moveStoreDeliveryGroup(configurationManager, { groupId: first.groupId, direction: 'down' });
    expect(moved.moved).toBe(true);
    const settings = await getStoreDeliverySettings(storeId);
    expect(settings?.groups.map((group) => `${group.name}:${group.priority}`)).toEqual(['Second:100', 'First:50']);

    const again = await moveStoreDeliveryGroup(configurationManager, { groupId: first.groupId, direction: 'down' });
    expect(again.moved).toBe(false);
  });

  it('deletes a group and returns its districts to the default charge', async () => {
    const group = await createGroup(configurationManager, { storeId, name: 'Bogura local', priority: 100, deliveryCharge: '40.00', districts: ['Bogura'] });
    await expect(quoteStoreDeliveryCharge(prisma, storeId, 'Bogura')).resolves.toMatchObject({ deliveryCharge: '40.00' });
    await deleteStoreDeliveryGroup(configurationManager, { groupId: group.groupId });
    await expect(quoteStoreDeliveryCharge(prisma, storeId, 'Bogura')).resolves.toMatchObject({ deliveryCharge: '60.00', source: 'DEFAULT' });
    expect(await prisma.storeDeliveryChargeDistrict.count()).toBe(0);
  });

  it('moves a district between groups only after it is released by its owner', async () => {
    const first = await createGroup(configurationManager, { storeId, name: 'First', priority: 100, deliveryCharge: '40.00', districts: ['Bogura'] });
    const second = await createGroup(configurationManager, { storeId, name: 'Second', priority: 50, deliveryCharge: '70.00', districts: ['Rangpur'] });

    // A district belongs to exactly one group, so taking it directly is refused.
    await expect(updateStoreDeliveryGroup(configurationManager, {
      groupId: first.groupId, name: 'First', priority: 100, deliveryCharge: '40.00', districts: ['Rangpur'],
    })).rejects.toMatchObject({ code: 'VALIDATION', message: expect.stringContaining('Second') });

    await updateStoreDeliveryGroup(configurationManager, {
      groupId: second.groupId, name: 'Second', priority: 50, deliveryCharge: '70.00', districts: ['Dinajpur'],
    });
    await updateStoreDeliveryGroup(configurationManager, {
      groupId: first.groupId, name: 'First', priority: 100, deliveryCharge: '40.00', districts: ['Rangpur'],
    });
    await expect(quoteStoreDeliveryCharge(prisma, storeId, 'Rangpur')).resolves.toMatchObject({ deliveryCharge: '40.00', groupName: 'First' });
    await expect(quoteStoreDeliveryCharge(prisma, storeId, 'Dinajpur')).resolves.toMatchObject({ deliveryCharge: '70.00', groupName: 'Second' });
  });

  it('reports the connected-store configuration an order form needs', async () => {
    const cards = await listStoreDeliveryConfigs([storeId]);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ storeId, defaultDeliveryCharge: '60.00', isActive: true, groups: [] });
  });
});

describe('order creation uses the store rate', () => {
  it('ignores the submitted delivery charge and stores the store rate', async () => {
    const { id } = await createOrder(clerk, orderInput({ deliveryCharge: '999.00' }) as never);
    const order = await prisma.order.findUniqueOrThrow({ where: { id }, select: { deliveryCharge: true, collectable: { select: { amount: true } } } });
    expect(order.deliveryCharge.toFixed(2)).toBe('60.00');
    expect(order.collectable?.amount.toFixed(2)).toBe('1060.00');
  });

  it('uses a district group rate for the order district', async () => {
    await createStoreDeliveryGroup(prisma, { storeId, name: 'Bogura local', priority: 100, deliveryCharge: '40.00', districts: ['Bogura'] });
    const { id } = await createOrder(clerk, orderInput() as never);
    const order = await prisma.order.findUniqueOrThrow({ where: { id } });
    expect(order.deliveryCharge.toFixed(2)).toBe('40.00');
  });

  it('rejects an override from a user without orders.edit_price', async () => {
    await expect(createOrder(clerk, orderInput({ deliveryCharge: '10.00', deliveryChargeOverride: true }) as never))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await prisma.order.count()).toBe(0);
  });

  it('allows a permitted override and audits it against the calculated amount', async () => {
    const { id } = await createOrder(admin, orderInput({ deliveryCharge: '10.00', deliveryChargeOverride: true }) as never);
    const order = await prisma.order.findUniqueOrThrow({ where: { id } });
    expect(order.deliveryCharge.toFixed(2)).toBe('10.00');
    const audit = await prisma.activityLog.findFirstOrThrow({ where: { entityId: id, action: 'ORDER_DELIVERY_CHARGE_OVERRIDE' } });
    expect(audit.afterData).toMatchObject({ deliveryCharge: '10.00' });
    expect(audit.beforeData).toMatchObject({ deliveryCharge: '60.00' });
  });

  it('never charges delivery on a counter sale', async () => {
    const { id } = await createOrder(clerk, orderInput({
      channel: 'IN_STORE', deliveryCharge: '60.00', deliveryChargeOverride: true, deliveryDistrict: '',
    }) as never);
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).deliveryCharge.toFixed(2)).toBe('0.00');
  });

  it('keeps historical order amounts when the store rate changes', async () => {
    const { id } = await createOrder(clerk, orderInput() as never);
    await updateStoreDefaultDeliveryCharge(configurationManager, { storeId, defaultDeliveryCharge: '150.00' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).deliveryCharge.toFixed(2)).toBe('60.00');
    const second = await createOrder(clerk, orderInput() as never);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: second.id } })).deliveryCharge.toFixed(2)).toBe('150.00');
  });

  it('recalculates when an edit moves the order to another district but keeps the amount otherwise', async () => {
    await createStoreDeliveryGroup(prisma, { storeId, name: 'Bogura local', priority: 100, deliveryCharge: '40.00', districts: ['Bogura'] });
    const { id } = await createOrder(clerk, orderInput() as never);
    const created = await prisma.order.findUniqueOrThrow({ where: { id } });
    expect(created.deliveryCharge.toFixed(2)).toBe('40.00');

    // Unrelated edit: the stored amount is preserved.
    await updateOrder(clerk, {
      orderId: id,
      expectedVersion: created.version,
      customerName: created.customerName ?? '',
      customerPhone: created.customerPhone ?? '',
      customerAltPhone: null,
      deliveryAddress: created.deliveryAddress ?? '',
      deliveryDistrict: created.deliveryDistrict ?? '',
      deliveryUpazila: null,
      deliveryNote: null,
      holdUntil: null,
      internalNote: null,
      lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
      deliveryCharge: '40.00',
      orderDiscountType: null,
      orderDiscountValue: null,
      reason: null,
      idempotencyKey: unique('order-edit'),
    });
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).deliveryCharge.toFixed(2)).toBe('40.00');

    // Moving to a district without a group re-derives the default rate.
    const current = await prisma.order.findUniqueOrThrow({ where: { id } });
    await updateOrder(clerk, {
      orderId: id,
      expectedVersion: current.version,
      customerName: current.customerName ?? '',
      customerPhone: current.customerPhone ?? '',
      customerAltPhone: null,
      deliveryAddress: current.deliveryAddress ?? '',
      deliveryDistrict: 'Rangpur',
      deliveryUpazila: null,
      deliveryNote: null,
      holdUntil: null,
      internalNote: null,
      lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
      deliveryCharge: '40.00',
      orderDiscountType: null,
      orderDiscountValue: null,
      reason: null,
      idempotencyKey: unique('order-edit'),
    });
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).deliveryCharge.toFixed(2)).toBe('60.00');
  });

  it('refuses to price an order for an inactive store', async () => {
    await prisma.store.update({ where: { id: storeId }, data: { isActive: false } });
    await expect(createOrder(clerk, orderInput() as never)).rejects.toMatchObject({ code: 'VALIDATION' });
  });
});
