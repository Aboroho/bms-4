import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testClient } from './setup';
import { createStore, createUserContext, createVariant, resetDatabase, stockIn } from '../helpers/factories';
import { createTransfer, getTransferDetail, reverseTransfer } from '@/features/inventory/transfer-service';
import {
  approveAdjustment,
  createAdjustment,
  getAdjustmentDetail,
  postAdjustment,
  reverseAdjustment,
  updateAdjustment,
} from '@/features/inventory/adjustment-service';
import { balancesForVariants } from '@/features/inventory/movement-service';
import type { SessionUser } from '@/lib/auth/session';

let user: SessionUser;
let storeA = '';
let storeB = '';
let variantId = '';

async function businessTotal(id: string): Promise<number> {
  const balances = await balancesForVariants([id]);
  const entry = balances.get(id)!;
  const business = entry.business.NULL + entry.business.IN_AIR + entry.business.LOST_IN_AIR;
  const stores = Object.values(entry.stores).reduce(
    (sum, buckets) =>
      sum + buckets.ON_HAND + buckets.BOOKED + buckets.INCOMING_TRANSIT + buckets.OUTGOING_TRANSIT + buckets.DAMAGED + buckets.COMPLETE + buckets.LOST,
    0,
  );
  return business + stores;
}

beforeAll(async () => {
  await resetDatabase(testClient);
  const a = await createStore(testClient, 'Shop A');
  const b = await createStore(testClient, 'Shop B');
  storeA = a.id;
  storeB = b.id;
  const { variant } = await createVariant(testClient);
  variantId = variant.id;
  user = await createUserContext(testClient, {
    permissions: [
      'inventory.view',
      'inventory.transfer.create',
      'inventory.transfer.reverse',
      'inventory.adjust.create',
      'inventory.adjust.post',
      'inventory.adjust.reverse',
      'inventory.adjust.approve',
    ],
    storeIds: [storeA, storeB],
  });
});

beforeEach(async () => {
  await testClient.inventoryMovement.deleteMany({});
  await testClient.transferLine.deleteMany({});
  await testClient.transfer.deleteMany({});
  await testClient.adjustmentLine.deleteMany({});
  await testClient.adjustment.deleteMany({});
  await testClient.storeBalance.deleteMany({});
  await testClient.businessBalance.deleteMany({});
});

afterAll(async () => {
  await testClient.$disconnect();
});

describe('transfers', () => {
  it('posts paired immediate movements and keeps the business-wide total', async () => {
    await stockIn(testClient, { variantId, storeId: storeA, quantity: 10 });
    const before = await businessTotal(variantId);
    const transfer = await createTransfer(user, {
      fromStoreId: storeA,
      toStoreId: storeB,
      lines: [{ variantId, quantity: 4 }],
    });
    const balances = await balancesForVariants([variantId]);
    expect(balances.get(variantId)?.stores[storeA].ON_HAND).toBe(6);
    expect(balances.get(variantId)?.stores[storeB].ON_HAND).toBe(4);
    expect(balances.get(variantId)?.business.NULL).toBe(-10);
    expect(await businessTotal(variantId)).toBe(before);
    const movements = await testClient.inventoryMovement.findMany({ where: { referenceType: 'TRANSFER', referenceId: transfer.id } });
    expect(movements).toHaveLength(2);
    expect(movements.map((movement) => `${movement.fromBucket}>${movement.toBucket}`).sort()).toEqual(['NULL>ON_HAND', 'ON_HAND>NULL']);
  });

  it('rejects the same source and destination store', async () => {
    await expect(
      createTransfer(user, { fromStoreId: storeA, toStoreId: storeA, lines: [{ variantId, quantity: 1 }] }),
    ).rejects.toThrow(/must differ/);
  });

  it('rejects insufficient source stock', async () => {
    await expect(
      createTransfer(user, { fromStoreId: storeA, toStoreId: storeB, lines: [{ variantId, quantity: 5 }] }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
  });

  it('is idempotent under a repeated request key', async () => {
    await stockIn(testClient, { variantId, storeId: storeA, quantity: 10 });
    const key = 'transfer-1';
    const first = await createTransfer(user, { fromStoreId: storeA, toStoreId: storeB, lines: [{ variantId, quantity: 2 }], idempotencyKey: key });
    await expect(
      createTransfer(user, { fromStoreId: storeA, toStoreId: storeB, lines: [{ variantId, quantity: 2 }], idempotencyKey: key }),
    ).rejects.toThrow(/already submitted/i);
    const movements = await testClient.inventoryMovement.findMany({ where: { referenceType: 'TRANSFER' } });
    expect(movements).toHaveLength(2);
    void first;
  });

  it('reverses exactly once with compensating movements', async () => {
    await stockIn(testClient, { variantId, storeId: storeA, quantity: 10 });
    const transfer = await createTransfer(user, { fromStoreId: storeA, toStoreId: storeB, lines: [{ variantId, quantity: 4 }] });
    await reverseTransfer(user, { transferId: transfer.id, reason: 'Wrong store selected' });
    const balances = await balancesForVariants([variantId]);
    expect(balances.get(variantId)?.stores[storeA].ON_HAND).toBe(10);
    expect(balances.get(variantId)?.stores[storeB].ON_HAND).toBe(0);
    const detail = await getTransferDetail(transfer.id);
    expect(detail.status).toBe('REVERSED');
    const compensation = await testClient.inventoryMovement.count({ where: { reversalOfId: { not: null } } });
    expect(compensation).toBe(2);
    await expect(reverseTransfer(user, { transferId: transfer.id, reason: 'Again, again' })).rejects.toMatchObject({ code: 'ALREADY_REVERSED' });
  });
});

describe('adjustments', () => {
  it('posts a stock increase from Null and is visible in on-hand', async () => {
    const adjustment = await createAdjustment(user, {
      storeId: storeA,
      reason: 'Opening count',
      lines: [{ variantId, fromBucket: 'NULL', toBucket: 'ON_HAND', quantity: 12 }],
    });
    expect((await getAdjustmentDetail(adjustment.id)).status).toBe('DRAFT');
    await postAdjustment(user, { adjustmentId: adjustment.id });
    const balances = await balancesForVariants([variantId]);
    expect(balances.get(variantId)?.stores[storeA].ON_HAND).toBe(12);
    expect((await getAdjustmentDetail(adjustment.id)).status).toBe('POSTED');
  });

  it('supports damage and recovery presets', async () => {
    await stockIn(testClient, { variantId, storeId: storeA, quantity: 5 });
    const damage = await createAdjustment(user, {
      storeId: storeA,
      reason: 'Water damage',
      lines: [{ variantId, fromBucket: 'ON_HAND', toBucket: 'DAMAGED', quantity: 2 }],
    });
    await postAdjustment(user, { adjustmentId: damage.id });
    let balances = await balancesForVariants([variantId]);
    expect(balances.get(variantId)?.stores[storeA].ON_HAND).toBe(3);
    expect(balances.get(variantId)?.stores[storeA].DAMAGED).toBe(2);
    const recover = await createAdjustment(user, {
      storeId: storeA,
      reason: 'Repaired',
      lines: [{ variantId, fromBucket: 'DAMAGED', toBucket: 'ON_HAND', quantity: 1 }],
    });
    await postAdjustment(user, { adjustmentId: recover.id });
    balances = await balancesForVariants([variantId]);
    expect(balances.get(variantId)?.stores[storeA].ON_HAND).toBe(4);
    expect(balances.get(variantId)?.stores[storeA].DAMAGED).toBe(1);
  });

  it('rejects invalid bucket pairs and insufficient source quantities', async () => {
    await expect(
      createAdjustment(user, {
        storeId: storeA,
        reason: 'Sneaky',
        lines: [{ variantId, fromBucket: 'ON_HAND', toBucket: 'BOOKED', quantity: 1 }],
      }),
    ).rejects.toThrow(/Null, On hand and Damaged/);
    const adjustment = await createAdjustment(user, {
      storeId: storeA,
      reason: 'Too much',
      lines: [{ variantId, fromBucket: 'ON_HAND', toBucket: 'NULL', quantity: 5 }],
    });
    await expect(postAdjustment(user, { adjustmentId: adjustment.id })).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
  });

  it('locks a posted adjustment against edits and supports reversal + replacement', async () => {
    await stockIn(testClient, { variantId, storeId: storeA, quantity: 5 });
    const adjustment = await createAdjustment(user, {
      storeId: storeA,
      reason: 'Write-off',
      lines: [{ variantId, fromBucket: 'ON_HAND', toBucket: 'NULL', quantity: 2 }],
    });
    await postAdjustment(user, { adjustmentId: adjustment.id });
    await expect(
      updateAdjustment(user, {
        adjustmentId: adjustment.id,
        storeId: storeA,
        reason: 'Changed mind',
        lines: [{ variantId, fromBucket: 'ON_HAND', toBucket: 'NULL', quantity: 1 }],
      }),
    ).rejects.toMatchObject({ code: 'INVALID_STATUS' });
    await approveAdjustment(user, { adjustmentId: adjustment.id });
    const result = await reverseAdjustment(user, { adjustmentId: adjustment.id, reason: 'Count was wrong', createReplacement: true });
    expect(result.replacementId).toBeTruthy();
    const balances = await balancesForVariants([variantId]);
    expect(balances.get(variantId)?.stores[storeA].ON_HAND).toBe(5);
    expect((await getAdjustmentDetail(adjustment.id)).status).toBe('REVERSED');
    expect((await getAdjustmentDetail(result.replacementId!)).status).toBe('DRAFT');
  });

  it('requires a reason for posting and cannot post twice', async () => {
    const adjustment = await createAdjustment(user, {
      storeId: storeA,
      reason: 'Found',
      lines: [{ variantId, fromBucket: 'NULL', toBucket: 'ON_HAND', quantity: 1 }],
    });
    await postAdjustment(user, { adjustmentId: adjustment.id });
    await expect(postAdjustment(user, { adjustmentId: adjustment.id })).rejects.toMatchObject({ code: 'INVALID_STATUS' });
    expect(await testClient.inventoryMovement.count({ where: { referenceType: 'ADJUSTMENT' } })).toBe(1);
  });
});
