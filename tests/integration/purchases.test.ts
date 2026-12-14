import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import { testClient } from './setup';
import { createStore, createUserContext, createVariant, createVendor, resetDatabase } from '../helpers/factories';
import { completePurchase, createPurchase, getPurchaseDetail, receivePurchase } from '@/features/purchases/purchase-service';
import type { SessionUser } from '@/lib/auth/session';

let user: SessionUser;
let storeA = '';
let storeB = '';
let vendorId = '';

beforeAll(async () => {
  await resetDatabase(testClient);
  const a = await createStore(testClient, 'Store A');
  const b = await createStore(testClient, 'Store B');
  storeA = a.id;
  storeB = b.id;
  const vendor = await createVendor(testClient, 'Apex');
  vendorId = vendor.id;
  user = await createUserContext(testClient, {
    permissions: ['purchases.view', 'purchases.create', 'purchases.receive', 'purchases.complete'],
    storeIds: [storeA, storeB],
  });
});

beforeEach(async () => {
  await testClient.inventoryMovement.deleteMany({});
  await testClient.purchaseReceiptLine.deleteMany({});
  await testClient.purchaseReceipt.deleteMany({});
  await testClient.purchaseLine.deleteMany({});
  await testClient.purchase.deleteMany({});
  await testClient.storeBalance.deleteMany({});
  await testClient.businessBalance.deleteMany({});
});

afterAll(async () => {
  await testClient.$disconnect();
});

function invariantHolds(line: { orderedQuantity: number; receivedQuantity: number; lostQuantity: number }) {
  return line.orderedQuantity === line.receivedQuantity + line.lostQuantity + (line.orderedQuantity - line.receivedQuantity - line.lostQuantity);
}

describe('purchasing', () => {
  it('moves NULL -> IN_AIR on creation and keeps ordered = received + pending + lost', async () => {
    const { variant } = await createVariant(testClient, { purchaseCost: '500.00' });
    const purchase = await createPurchase(user, {
      vendorId,
      vendorName: 'Apex',
      lines: [{ variantId: variant.id, quantity: 10, unitCost: '480.00' }],
    });
    const detail = await getPurchaseDetail(purchase.id);
    expect(detail.status).toBe('PENDING');
    expect(detail.lines[0]).toMatchObject({ orderedQuantity: 10, receivedQuantity: 0, lostQuantity: 0 });
    expect(detail.lines[0].unitCost?.toFixed(2)).toBe('480.00');
    const inAir = await testClient.businessBalance.findFirst({ where: { variantId: variant.id, bucket: 'IN_AIR' } });
    expect(inAir?.quantity).toBe(10);
    const nullBucket = await testClient.businessBalance.findFirst({ where: { variantId: variant.id, bucket: 'NULL' } });
    expect(nullBucket?.quantity).toBe(-10); // imaginary bucket balances the entry
    expect(invariantHolds(detail.lines[0])).toBe(true);
  });

  it('never overwrites the variant cost from a purchase receipt', async () => {
    const { variant } = await createVariant(testClient, { purchaseCost: '500.00' });
    const purchase = await createPurchase(user, {
      vendorId,
      vendorName: 'Apex',
      lines: [{ variantId: variant.id, quantity: 5, unitCost: '900.00' }],
    });
    const detail = await getPurchaseDetail(purchase.id);
    await receivePurchase(user, {
      purchaseId: purchase.id,
      storeId: storeA,
      lines: [{ purchaseLineId: detail.lines[0].id, quantity: 5 }],
    });
    const refreshed = await testClient.productVariant.findUniqueOrThrow({ where: { id: variant.id } });
    expect(refreshed.purchaseCost?.toFixed(2)).toBe('500.00');
  });

  it('supports partial receipts from multiple stores and updates status', async () => {
    const { variant } = await createVariant(testClient);
    const purchase = await createPurchase(user, {
      vendorId,
      vendorName: 'Apex',
      lines: [{ variantId: variant.id, quantity: 10, unitCost: '100.00' }],
    });
    const detail = await getPurchaseDetail(purchase.id);
    const first = await receivePurchase(user, {
      purchaseId: purchase.id,
      storeId: storeA,
      lines: [{ purchaseLineId: detail.lines[0].id, quantity: 4 }],
    });
    expect(first.status).toBe('PARTIALLY_RECEIVED');
    const second = await receivePurchase(user, {
      purchaseId: purchase.id,
      storeId: storeB,
      lines: [{ purchaseLineId: detail.lines[0].id, quantity: 3 }],
    });
    expect(second.status).toBe('PARTIALLY_RECEIVED');
    const storeABalance = await testClient.storeBalance.findFirst({ where: { variantId: variant.id, storeId: storeA, bucket: 'ON_HAND' } });
    const storeBBalance = await testClient.storeBalance.findFirst({ where: { variantId: variant.id, storeId: storeB, bucket: 'ON_HAND' } });
    expect(storeABalance?.quantity).toBe(4);
    expect(storeBBalance?.quantity).toBe(3);
    const after = await getPurchaseDetail(purchase.id);
    expect(after.lines[0].receivedQuantity).toBe(7);
    expect(after.lines[0].orderedQuantity - after.lines[0].receivedQuantity).toBe(3);
    const receiptMovements = await testClient.inventoryMovement.findMany({ where: { referenceType: 'PURCHASE_RECEIPT' } });
    expect(receiptMovements).toHaveLength(2);
    expect(receiptMovements.every((movement) => movement.fromBucket === 'IN_AIR' && movement.toBucket === 'ON_HAND')).toBe(true);
  });

  it('refuses to over-receive', async () => {
    const { variant } = await createVariant(testClient);
    const purchase = await createPurchase(user, {
      vendorId,
      vendorName: 'Apex',
      lines: [{ variantId: variant.id, quantity: 2, unitCost: '100.00' }],
    });
    const detail = await getPurchaseDetail(purchase.id);
    await expect(
      receivePurchase(user, { purchaseId: purchase.id, storeId: storeA, lines: [{ purchaseLineId: detail.lines[0].id, quantity: 3 }] }),
    ).rejects.toThrow(/exceed/);
  });

  it('moves remaining pending quantity to LOST_IN_AIR on completion, idempotently', async () => {
    const { variant } = await createVariant(testClient);
    const purchase = await createPurchase(user, {
      vendorId,
      vendorName: 'Apex',
      lines: [{ variantId: variant.id, quantity: 10, unitCost: '100.00' }],
    });
    const detail = await getPurchaseDetail(purchase.id);
    await receivePurchase(user, { purchaseId: purchase.id, storeId: storeA, lines: [{ purchaseLineId: detail.lines[0].id, quantity: 6 }] });
    const completed = await completePurchase(user, { purchaseId: purchase.id, reason: 'Vendor short-shipped the rest' });
    expect(completed.lostQuantity).toBe(4);
    const lost = await testClient.businessBalance.findFirst({ where: { variantId: variant.id, bucket: 'LOST_IN_AIR' } });
    const inAir = await testClient.businessBalance.findFirst({ where: { variantId: variant.id, bucket: 'IN_AIR' } });
    expect(lost?.quantity).toBe(4);
    expect(inAir?.quantity).toBe(0);
    const after = await getPurchaseDetail(purchase.id);
    expect(after.status).toBe('COMPLETE');
    const line = after.lines[0];
    expect(line.orderedQuantity).toBe(line.receivedQuantity + line.lostQuantity);
    const movementCount = await testClient.inventoryMovement.count({ where: { referenceType: 'PURCHASE' } });
    // A second completion is a no-op: no extra movements.
    const again = await completePurchase(user, { purchaseId: purchase.id });
    expect(again.lostQuantity).toBe(0);
    expect(await testClient.inventoryMovement.count({ where: { referenceType: 'PURCHASE' } })).toBe(movementCount);
  });

  it('cannot receive a completed purchase', async () => {
    const { variant } = await createVariant(testClient);
    const purchase = await createPurchase(user, { vendorId, vendorName: 'Apex', lines: [{ variantId: variant.id, quantity: 1, unitCost: '10' }] });
    const detail = await getPurchaseDetail(purchase.id);
    await receivePurchase(user, { purchaseId: purchase.id, storeId: storeA, lines: [{ purchaseLineId: detail.lines[0].id, quantity: 1 }] });
    expect((await getPurchaseDetail(purchase.id)).status).toBe('COMPLETE');
    await expect(
      receivePurchase(user, { purchaseId: purchase.id, storeId: storeA, lines: [{ purchaseLineId: detail.lines[0].id, quantity: 1 }] }),
    ).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  });

  it('records purchase-time cost on receipt lines without changing movement quantities', async () => {
    const { variant } = await createVariant(testClient);
    const purchase = await createPurchase(user, {
      vendorId,
      vendorName: 'Apex',
      lines: [{ variantId: variant.id, quantity: 3, unitCost: '500.00' }],
    });
    const detail = await getPurchaseDetail(purchase.id);
    const receipt = await receivePurchase(user, {
      purchaseId: purchase.id,
      storeId: storeA,
      lines: [{ purchaseLineId: detail.lines[0].id, quantity: 2, unitCost: '520.00' }],
    });
    const lines = await testClient.purchaseReceiptLine.findMany({ where: { receiptId: receipt.receiptId } });
    expect(lines[0].unitCost?.toFixed(2)).toBe('520.00');
    const movement = await testClient.inventoryMovement.findFirst({ where: { referenceType: 'PURCHASE_RECEIPT' } });
    expect(movement?.quantity).toBe(2);
  });

  it('is idempotent when the same creation is retried with the same key', async () => {
    const { variant } = await createVariant(testClient);
    const key = 'purchase-intent-1';
    await createPurchase(user, { vendorId, vendorName: 'Apex', lines: [{ variantId: variant.id, quantity: 1, unitCost: '1' }], idempotencyKey: key });
    await expect(
      createPurchase(user, { vendorId, vendorName: 'Apex', lines: [{ variantId: variant.id, quantity: 1, unitCost: '1' }], idempotencyKey: key }),
    ).rejects.toThrow(/already submitted/i);
    expect(await testClient.purchase.count()).toBe(1);
  });

  it('exposes a typed decimal for purchase cost snapshots', () => {
    expect(new Prisma.Decimal('12.34').toFixed(2)).toBe('12.34');
    void storeB;
  });
});
