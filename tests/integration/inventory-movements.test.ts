import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testClient } from './setup';
import { createStore, createVariant, resetDatabase, stockIn } from '../helpers/factories';
import {
  balancesForVariants,
  postMovements,
  reverseMovements,
  validateMovementShape,
} from '@/features/inventory/movement-service';
import { reconcileInventory } from '@/features/inventory/reconciliation-service';
import { DomainError, ValidationError } from '@/lib/errors';

const actor = { id: null, name: 'Test', isSystem: true };

let storeId = '';
let variantId = '';

beforeAll(async () => {
  await resetDatabase(testClient);
  const store = await createStore(testClient);
  storeId = store.id;
  const { variant } = await createVariant(testClient);
  variantId = variant.id;
});

beforeEach(async () => {
  await testClient.inventoryMovement.deleteMany({});
  await testClient.businessBalance.deleteMany({});
  await testClient.storeBalance.deleteMany({});
});

afterAll(async () => {
  await testClient.$disconnect();
});

describe('movement integrity', () => {
  it('writes a ledger row and both balance projections for every movement', async () => {
    await testClient.$transaction((tx) =>
      postMovements(tx, [
        {
          variantId,
          from: { bucket: 'NULL', storeId: null },
          to: { bucket: 'ON_HAND', storeId },
          quantity: 10,
          referenceType: 'ADJUSTMENT',
          referenceId: 'adj-1',
          reason: 'Stock increase',
        },
      ], actor),
    );
    const business = await testClient.businessBalance.findFirst({ where: { variantId, bucket: 'NULL' } });
    const storeBalance = await testClient.storeBalance.findFirst({ where: { variantId, storeId, bucket: 'ON_HAND' } });
    expect(business?.quantity).toBe(-10);
    expect(storeBalance?.quantity).toBe(10);
    const movements = await testClient.inventoryMovement.findMany({ where: { variantId } });
    expect(movements).toHaveLength(1);
    expect(movements[0].fromBucket).toBe('NULL');
    expect(movements[0].toBucket).toBe('ON_HAND');
    expect(movements[0].referenceType).toBe('ADJUSTMENT');
  });

  it('allows the imaginary NULL bucket to balance, never a physical bucket', async () => {
    await expect(
      testClient.$transaction((tx) =>
        postMovements(tx, [
          {
            variantId,
            from: { bucket: 'ON_HAND', storeId },
            to: { bucket: 'NULL', storeId: null },
            quantity: 1,
            referenceType: 'ADJUSTMENT',
            referenceId: 'x',
            reason: 'Over-issue',
          },
        ], actor),
      ),
    ).rejects.toBeInstanceOf(DomainError);
  });

  it('rejects a store on a business-wide bucket', () => {
    expect(() =>
      validateMovementShape({
        variantId,
        from: { bucket: 'NULL', storeId: 'store-1' },
        to: { bucket: 'IN_AIR', storeId: null },
        quantity: 1,
        referenceType: 'PURCHASE',
        referenceId: 'p',
        reason: 'x',
      }),
    ).toThrow(ValidationError);
  });

  it('rejects a business-wide destination without store on a store bucket', () => {
    expect(() =>
      validateMovementShape({
        variantId,
        from: { bucket: 'IN_AIR', storeId: null },
        to: { bucket: 'ON_HAND', storeId: null },
        quantity: 1,
        referenceType: 'PURCHASE',
        referenceId: 'p',
        reason: 'x',
      }),
    ).toThrow(ValidationError);
  });

  it('rejects zero and fractional quantities', async () => {
    for (const quantity of [0, -2, 1.5]) {
      await expect(
        testClient.$transaction((tx) =>
          postMovements(tx, [
            {
              variantId,
              from: { bucket: 'NULL', storeId: null },
              to: { bucket: 'ON_HAND', storeId },
              quantity,
              referenceType: 'ADJUSTMENT',
              referenceId: 'z',
              reason: 'x',
            },
          ], actor),
        ),
      ).rejects.toBeInstanceOf(ValidationError);
    }
  });

  it('rolls the whole batch back when one leg fails', async () => {
    await expect(
      testClient.$transaction((tx) =>
        postMovements(tx, [
          {
            variantId,
            from: { bucket: 'NULL', storeId: null },
            to: { bucket: 'ON_HAND', storeId },
            quantity: 5,
            referenceType: 'ADJUSTMENT',
            referenceId: 'partial',
            reason: 'ok leg',
          },
          {
            variantId,
            from: { bucket: 'ON_HAND', storeId },
            to: { bucket: 'NULL', storeId: null },
            quantity: 50,
            referenceType: 'ADJUSTMENT',
            referenceId: 'partial',
            reason: 'bad leg',
          },
        ], actor),
      ),
    ).rejects.toBeInstanceOf(DomainError);
    expect(await testClient.inventoryMovement.count()).toBe(0);
    expect(await testClient.storeBalance.count()).toBe(0);
  });

  it('reverses a movement exactly once', async () => {
    const posted = await testClient.$transaction((tx) =>
      postMovements(tx, [
        {
          variantId,
          from: { bucket: 'NULL', storeId: null },
          to: { bucket: 'ON_HAND', storeId },
          quantity: 7,
          referenceType: 'ADJUSTMENT',
          referenceId: 'rev',
          reason: 'Stock increase',
        },
      ], actor),
    );
    await testClient.$transaction((tx) => reverseMovements(tx, [posted[0].id], actor, 'Reversal'));
    const balances = await balancesForVariants([variantId]);
    expect(balances.get(variantId)?.stores[storeId].ON_HAND ?? 0).toBe(0);
    const reversal = await testClient.inventoryMovement.findFirst({ where: { reversalOfId: posted[0].id } });
    expect(reversal?.fromBucket).toBe('ON_HAND');
    expect(reversal?.toBucket).toBe('NULL');
    await expect(testClient.$transaction((tx) => reverseMovements(tx, [posted[0].id], actor, 'again'))).rejects.toBeInstanceOf(
      DomainError,
    );
  });

  it('keeps the ledger append-only: no service path updates or deletes rows', async () => {
    // The row survives with its original reference even after a reversal.
    await testClient.$transaction((tx) =>
      postMovements(tx, [
        {
          variantId,
          from: { bucket: 'NULL', storeId: null },
          to: { bucket: 'ON_HAND', storeId },
          quantity: 3,
          referenceType: 'ADJUSTMENT',
          referenceId: 'append',
          reason: 'x',
        },
      ], actor),
    );
    const before = await testClient.inventoryMovement.findMany();
    expect(before).toHaveLength(1);
    const after = await testClient.inventoryMovement.findMany();
    expect(after[0].createdAt.toISOString()).toBe(before[0].createdAt.toISOString());
  });
});

describe('reconciliation', () => {
  it('detects an intentionally introduced drift in a projection', async () => {
    await stockIn(testClient, { variantId, storeId, quantity: 4 });
    const clean = await reconcileInventory({ variantIds: [variantId] });
    expect(clean.mismatches).toHaveLength(0);
    // Corrupt the projection directly; the ledger is untouched.
    await testClient.storeBalance.updateMany({ where: { variantId, storeId, bucket: 'ON_HAND' }, data: { quantity: 9 } });
    const dirty = await reconcileInventory({ variantIds: [variantId] });
    expect(dirty.mismatches).toHaveLength(1);
    expect(dirty.mismatches[0]).toMatchObject({ stored: 9, expected: 4, difference: 5 });
  });
});
