import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { changeOrderStatus, createOrder, updateOrderNote } from '@/features/orders/server';

/**
 * Order note update regressions (task p/2C).
 *
 * Each note has exactly one stored value in the existing `internalNote` /
 * `courierNote` columns, and the dedicated command writes ONLY the requested
 * note: saving one never overwrites the other, never submits the rest of the
 * order, reuses the order-edit authorization (store scope, `orders.edit`,
 * after-dispatch restriction) and guards against concurrent edits with the
 * optimistic-lock version.
 */

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let editor: Awaited<ReturnType<typeof createUserContext>>;
let viewer: Awaited<ReturnType<typeof createUserContext>>;
let foreignEditor: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function makeProduct(title: string): Promise<string> {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title,
    baseSku: unique('NOTE').toUpperCase(),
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
    variants: [{ sku: unique('NVAR').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '1000.00', cost: '600.00', isActive: true }],
  });
  return (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
}

async function seedOrder(overrides: Record<string, unknown> = {}) {
  const { id } = await createOrder(admin, {
    storeId,
    channel: 'FACEBOOK' as const,
    orderDate: '',
    customerId: null,
    customerName: unique('Buyer'),
    customerPhone: '01712345678',
    customerAltPhone: null,
    saveCustomer: true,
    internalNote: 'Original internal note',
    deliveryAddress: '12 Test Road',
    deliveryDistrict: 'Bogura',
    deliveryUpazila: 'Sadar',
    deliveryNote: null,
    lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
    deliveryCharge: '60.00',
    orderDiscountType: null,
    orderDiscountValue: null,
    amountPaid: null,
    idempotencyKey: unique('note-order'),
    ...overrides,
  });
  return id;
}

async function orderRow(id: string) {
  return prisma.order.findUniqueOrThrow({ where: { id }, include: { lines: true } });
}

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  stockItemId = await makeProduct(unique('Note item'));
  await seedStockIn(prisma, { storeId, stockItemId, quantity: 10, actorName: admin.name });
  editor = await createUserContext(prisma, { permissions: ['orders.view', 'orders.edit'], storeIds: [storeId] });
  viewer = await createUserContext(prisma, { permissions: ['orders.view'], storeIds: [storeId] });
  const otherStoreId = (await createStore(prisma)).id;
  foreignEditor = await createUserContext(prisma, { permissions: ['orders.view', 'orders.edit'], storeIds: [otherStoreId] });
});

describe('updateOrderNote', () => {
  it('updates only the requested note and never touches the other note or the rest of the order', async () => {
    const id = await seedOrder();
    await updateOrderNote(admin, { orderId: id, note: 'courier', value: 'Gate code 4321', expectedVersion: (await orderRow(id)).version });
    const before = await orderRow(id);

    const result = await updateOrderNote(editor, { orderId: id, note: 'internal', value: '  Call before delivery  ', expectedVersion: before.version });

    const after = await orderRow(id);
    expect(result.note).toBe('internal');
    expect(result.value).toBe('Call before delivery'); // trimmed
    expect(after.internalNote).toBe('Call before delivery');
    // The courier note and every other field are exactly as they were.
    expect(after.courierNote).toBe('Gate code 4321');
    expect(after.status).toBe(before.status);
    expect(after.grossAmount.toString()).toBe(before.grossAmount.toString());
    expect(after.customerName).toBe(before.customerName);
    expect(after.lines).toHaveLength(before.lines.length);
    expect(after.version).toBe(before.version + 1);

    // And the reverse: updating the courier note leaves the internal note alone.
    const second = await updateOrderNote(editor, { orderId: id, note: 'courier', value: null, expectedVersion: after.version });
    const final = await orderRow(id);
    expect(second.value).toBeNull();
    expect(final.courierNote).toBeNull();
    expect(final.internalNote).toBe('Call before delivery');
  });

  it('clears a note with null and treats an unchanged value as a no-op without a version bump', async () => {
    const id = await seedOrder();
    const before = await orderRow(id);

    const noop = await updateOrderNote(editor, { orderId: id, note: 'internal', value: 'Original internal note', expectedVersion: before.version });
    expect(noop.version).toBe(before.version);
    expect((await orderRow(id)).version).toBe(before.version);

    const cleared = await updateOrderNote(editor, { orderId: id, note: 'internal', value: null, expectedVersion: before.version });
    expect(cleared.value).toBeNull();
    expect((await orderRow(id)).internalNote).toBeNull();
  });

  it('rejects a stale expectedVersion with a version conflict instead of overwriting a concurrent edit', async () => {
    const id = await seedOrder();
    const before = await orderRow(id);

    await updateOrderNote(editor, { orderId: id, note: 'internal', value: 'First writer wins', expectedVersion: before.version });

    await expect(
      updateOrderNote(editor, { orderId: id, note: 'internal', value: 'Stale writer', expectedVersion: before.version }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect((await orderRow(id)).internalNote).toBe('First writer wins');
  });

  it('enforces the existing authorization: edit permission, store scope and the after-dispatch restriction', async () => {
    const id = await seedOrder();
    const version = (await orderRow(id)).version;

    // No orders.edit → forbidden.
    await expect(
      updateOrderNote(viewer, { orderId: id, note: 'internal', value: 'Nope', expectedVersion: version }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // Right permission, wrong store → forbidden.
    await expect(
      updateOrderNote(foreignEditor, { orderId: id, note: 'internal', value: 'Nope', expectedVersion: version }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // A courier booking locks the order for plain editors without
    // orders.edit_after_dispatch — the same restriction as every order edit.
    await changeOrderStatus(admin, { orderId: id, status: 'CONFIRMED' });
    await prisma.order.update({ where: { id }, data: { courierStatus: 'BOOKED' } });
    const bookedVersion = (await orderRow(id)).version;
    await expect(
      updateOrderNote(editor, { orderId: id, note: 'internal', value: 'Too late', expectedVersion: bookedVersion }),
    ).rejects.toMatchObject({ code: 'EDIT_REQUIRES_ADMIN' });
    // The admin override still works.
    const saved = await updateOrderNote(admin, { orderId: id, note: 'internal', value: 'Admin correction', expectedVersion: bookedVersion });
    expect(saved.value).toBe('Admin correction');
  });

  it('refuses a courier note on an in-store counter sale and reuses the after-dispatch rules there', async () => {
    const id = await seedOrder({ channel: 'IN_STORE', deliveryAddress: null, deliveryDistrict: null, deliveryUpazila: null });
    const version = (await orderRow(id)).version;

    // Counter sales are born Delivered + Settled, so a plain editor hits the
    // same after-dispatch restriction as any other order edit…
    await expect(
      updateOrderNote(editor, { orderId: id, note: 'internal', value: 'Counter sale note', expectedVersion: version }),
    ).rejects.toMatchObject({ code: 'EDIT_REQUIRES_ADMIN' });
    // …and even an admin cannot write a courier note where no courier exists.
    await expect(
      updateOrderNote(admin, { orderId: id, note: 'courier', value: 'No courier here', expectedVersion: version }),
    ).rejects.toMatchObject({ code: 'COURIER_NOTE_NOT_APPLICABLE' });
    // The internal note still works for the admin on a counter sale.
    const saved = await updateOrderNote(admin, { orderId: id, note: 'internal', value: 'Counter sale note', expectedVersion: version });
    expect(saved.value).toBe('Counter sale note');
  });

  it('records the change in the existing activity audit with before and after values', async () => {
    const id = await seedOrder();
    const before = await orderRow(id);

    await updateOrderNote(editor, { orderId: id, note: 'internal', value: 'Audited value', expectedVersion: before.version });

    const entry = await prisma.activityLog.findFirst({
      where: { entityId: id, action: 'ORDER_INTERNAL_NOTE_UPDATED' },
    });
    expect(entry).not.toBeNull();
    expect(entry!.actorName).toBe(editor.name);
    expect(entry!.isSystem).toBe(false);
    expect(entry!.beforeData).toEqual({ note: 'Original internal note' });
    expect(entry!.afterData).toEqual({ note: 'Audited value' });
  });

  it('rejects values beyond the note length limits', async () => {
    const id = await seedOrder();
    const version = (await orderRow(id)).version;

    await expect(
      updateOrderNote(editor, { orderId: id, note: 'courier', value: 'x'.repeat(501), expectedVersion: version }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(
      updateOrderNote(editor, { orderId: id, note: 'internal', value: 'x'.repeat(1001), expectedVersion: version }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });
});
