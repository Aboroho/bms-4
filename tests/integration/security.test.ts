import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testClient } from './setup';
import { createStore, createUserContext, createVariant, resetDatabase, stockIn } from '../helpers/factories';
import { createOrder, getOrderDetail, runOrderAction } from '@/features/orders/order-service';
import { actorFromUser, transitionOrderLines } from '@/features/orders/transition-service';
import { createTransfer } from '@/features/inventory/transfer-service';
import { createAdjustment, postAdjustment } from '@/features/inventory/adjustment-service';
import { completePurchase, createPurchase, getPurchaseDetail, receivePurchase } from '@/features/purchases/purchase-service';
import { bookOrderWithCourier, getCourierAccountSafe, saveCourierAccount } from '@/features/courier/courier-service';
import { canAccessStore } from '@/lib/auth/session';
import type { SessionUser } from '@/lib/auth/session';

let storeA = '';
let storeB = '';
let variantId = '';

let orderStaff: SessionUser;
let storeManager: SessionUser;
let accountant: SessionUser;

beforeAll(async () => {
  await resetDatabase(testClient);
  const a = await createStore(testClient, 'Sec A');
  const b = await createStore(testClient, 'Sec B');
  storeA = a.id;
  storeB = b.id;
  const { variant } = await createVariant(testClient);
  variantId = variant.id;

  orderStaff = await createUserContext(testClient, {
    permissions: ['orders.view', 'orders.create', 'orders.status.confirm', 'orders.status.cancel'],
    storeIds: [storeA],
  });
  storeManager = await createUserContext(testClient, {
    permissions: [
      'orders.view',
      'orders.create',
      'orders.status.confirm',
      'orders.status.dispatch',
      'orders.status.cancel',
      'inventory.view',
      'inventory.transfer.create',
      'inventory.adjust.create',
      'inventory.adjust.post',
    ],
    storeIds: [storeA],
  });
  accountant = await createUserContext(testClient, {
    permissions: ['purchases.view', 'purchases.create', 'purchases.receive', 'purchases.complete'],
    storeIds: [storeA, storeB],
  });
});

beforeEach(async () => {
  await testClient.inventoryMovement.deleteMany({});
  await testClient.orderStatusHistory.deleteMany({});
  await testClient.orderLine.deleteMany({});
  await testClient.order.deleteMany({});
  await testClient.transferLine.deleteMany({});
  await testClient.transfer.deleteMany({});
  await testClient.adjustmentLine.deleteMany({});
  await testClient.adjustment.deleteMany({});
  await testClient.purchaseReceiptLine.deleteMany({});
  await testClient.purchaseReceipt.deleteMany({});
  await testClient.purchaseLine.deleteMany({});
  await testClient.purchase.deleteMany({});
  await testClient.courierBooking.deleteMany({});
  await testClient.courierAccount.deleteMany({});
  await testClient.storeBalance.deleteMany({});
  await testClient.businessBalance.deleteMany({});
});

afterAll(async () => {
  await testClient.$disconnect();
});

async function makeOrder(user: SessionUser, quantity = 1, storeId = storeA) {
  return createOrder(user, {
    storeId,
    channel: 'FACEBOOK',
    customerName: 'Security Customer',
    lines: [{ variantId, quantity, unitPrice: '1000.00' }],
  });
}

describe('backend permission enforcement', () => {
  it('blocks a transition the user has no permission for', async () => {
    await stockIn(testClient, { variantId, storeId: storeA, quantity: 5 });
    const order = await makeOrder(orderStaff, 1);
    const detail = await getOrderDetail(order.id);
    await expect(
      transitionOrderLines(actorFromUser(orderStaff), [{ orderLineId: detail.lines[0].id, to: 'DISPATCHED', quantity: 1 }]),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    // Nothing was applied.
    const line = await testClient.orderLine.findUniqueOrThrow({ where: { id: detail.lines[0].id } });
    expect(line.status).toBe('PENDING');
  });

  it('applies the permission per target status, not per order', async () => {
    await stockIn(testClient, { variantId, storeId: storeA, quantity: 5 });
    const order = await makeOrder(orderStaff, 1);
    const detail = await getOrderDetail(order.id);
    const confirmed = await transitionOrderLines(actorFromUser(orderStaff), [
      { orderLineId: detail.lines[0].id, to: 'CONFIRMED', quantity: 1 },
    ]);
    expect(confirmed.applied[0].toStatus).toBe('CONFIRMED');
    // The same user may not hold the line.
    await expect(
      transitionOrderLines(actorFromUser(orderStaff), [{ orderLineId: confirmed.applied[0].lineId, to: 'ON_HOLD', quantity: 1 }]),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('requires the override permission for an exceptional correction', async () => {
    await stockIn(testClient, { variantId, storeId: storeA, quantity: 2 });
    const order = await makeOrder(orderStaff, 1);
    const detail = await getOrderDetail(order.id);
    const lineId = detail.lines[0].id;
    await testClient.orderLine.update({ where: { id: lineId }, data: { status: 'DAMAGED' } });
    await expect(
      transitionOrderLines(actorFromUser(orderStaff), [{ orderLineId: lineId, to: 'RETURNED', quantity: 1, override: true, reason: 'Wrong status' }]),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('blocks cross-store operations for a store-scoped user', async () => {
    await stockIn(testClient, { variantId, storeId: storeB, quantity: 5 });
    expect(canAccessStore(storeManager, storeB)).toBe(false);
    await expect(
      createTransfer(storeManager, { fromStoreId: storeB, toStoreId: storeA, lines: [{ variantId, quantity: 1 }] }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('blocks a user without the transfer permission entirely', async () => {
    await stockIn(testClient, { variantId, storeId: storeA, quantity: 5 });
    await expect(
      createTransfer(accountant, { fromStoreId: storeA, toStoreId: storeB, lines: [{ variantId, quantity: 1 }] }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('blocks posting an adjustment without the post permission', async () => {
    const adjustment = await createAdjustment(storeManager, {
      storeId: storeA,
      reason: 'Opening',
      lines: [{ variantId, fromBucket: 'NULL', toBucket: 'ON_HAND', quantity: 1 }],
    });
    await expect(postAdjustment(orderStaff, { adjustmentId: adjustment.id })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await testClient.inventoryMovement.count()).toBe(0);
  });

  it('blocks purchasing actions for order staff and keeps purchases for accountants', async () => {
    const vendor = await testClient.vendor.findFirst({});
    const vendorId = vendor?.id ?? (await testClient.vendor.create({ data: { code: 'SEC1', name: 'Sec Vendor' } })).id;
    await expect(
      createPurchase(orderStaff, { vendorId, vendorName: 'Sec Vendor', lines: [{ variantId, quantity: 1, unitCost: '10.00' }] }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const purchase = await createPurchase(accountant, {
      vendorId,
      vendorName: 'Sec Vendor',
      lines: [{ variantId, quantity: 1, unitCost: '10.00' }],
    });
    const detail = await getPurchaseDetail(purchase.id);
    await expect(
      receivePurchase(orderStaff as never, { purchaseId: purchase.id, storeId: storeA, lines: [{ purchaseLineId: detail.lines[0].id, quantity: 1 }] }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await receivePurchase(accountant, { purchaseId: purchase.id, storeId: storeA, lines: [{ purchaseLineId: detail.lines[0].id, quantity: 1 }] });
    expect((await getPurchaseDetail(purchase.id)).status).toBe('COMPLETE');
    await expect(completePurchase(orderStaff as never, { purchaseId: purchase.id })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('never returns courier secrets to the UI payload', async () => {
    // The service is permission-gated for real users; the administrator (seed
    // owner) path writes the row.
    const admin = await createUserContext(testClient, { isAdministrator: true });
    await saveCourierAccount(admin, {
      apiKey: 'secret-api-key',
      secretKey: 'super-secret-key',
      webhookSecret: 'webhook-signing-secret',
      isActive: true,
    });
    await testClient.courierAccount.upsert({
      where: { provider: 'steadfast' },
      create: { provider: 'steadfast', apiKey: 'secret-api-key', secretKey: 'super-secret-key', webhookSecret: 'webhook-signing-secret', isActive: true },
      update: { apiKey: 'secret-api-key', secretKey: 'super-secret-key', webhookSecret: 'webhook-signing-secret', isActive: true },
    });
    const safe = await getCourierAccountSafe();
    const serialized = JSON.stringify(safe);
    expect(serialized).not.toContain('secret-api-key');
    expect(serialized).not.toContain('super-secret-key');
    expect(serialized).not.toContain('webhook-signing-secret');
    expect(safe).toMatchObject({ provider: 'steadfast', hasCredentials: true, webhookConfigured: true });
  });

  it('rejects a courier booking attempt from a user without courier permissions', async () => {
    const order = await makeOrder(storeManager, 1);
    await expect(bookOrderWithCourier(orderStaff, { orderId: order.id })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('does not leak existence of records from another store', async () => {
    const order = await makeOrder(storeManager, 1);
    // storeManager only belongs to store A; the order is in store A, so this is visible.
    const detail = await getOrderDetail(order.id);
    expect(detail.storeId).toBe(storeA);
    // A store B order is not readable by the A-scoped user. The accountant has
    // no order permissions at all, so orders are created by the store manager's
    // ADMIN counterpart here and read through the viewer-scoped getter.
    const admin = await createUserContext(testClient, { isAdministrator: true });
    const foreign = await createOrder(admin, {
      storeId: storeB,
      channel: 'FACEBOOK',
      customerName: 'Other store',
      lines: [{ variantId, quantity: 1, unitPrice: '100.00' }],
    });
    await expect(getOrderDetail(foreign.id, storeManager)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('refuses to run order-level actions without the corresponding permission', async () => {
    await stockIn(testClient, { variantId, storeId: storeA, quantity: 1 });
    const order = await makeOrder(storeManager, 1);
    // The accountant can read purchasing data but holds no order permissions.
    await expect(runOrderAction(accountant, { orderId: order.id, action: 'confirm' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    // And cannot create orders at all.
    await expect(makeOrder(accountant, 1, storeA)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('validates and rejects malformed input at the boundary', async () => {
    await expect(
      createOrder(storeManager, {
        storeId: storeA,
        channel: 'FACEBOOK',
        customerName: 'Bad',
        lines: [{ variantId: 'does-not-exist', quantity: 1, unitPrice: '10.00' }],
      }),
    ).rejects.toMatchObject({ code: expect.stringMatching(/NOT_FOUND|VALIDATION/) });
    // Domain validation still runs behind the schema layer.
    await expect(
      createOrder(storeManager, {
        storeId: storeA,
        channel: 'FACEBOOK',
        customerName: '   ',
        lines: [{ variantId, quantity: 0, unitPrice: '10.00' }],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });
});
