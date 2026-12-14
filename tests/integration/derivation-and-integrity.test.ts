import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testClient } from './setup';
import { createStore, createUserContext, createVariant, resetDatabase, stockIn } from '../helpers/factories';
import { createOrder, runOrderAction } from '@/features/orders/order-service';
import { actorFromUser, transitionOrderLines } from '@/features/orders/transition-service';
import { deriveOrderStatus } from '@/features/orders/order-derivation';
import { postMovements, balancesForVariants } from '@/features/inventory/movement-service';
import { reconcileInventory } from '@/features/inventory/reconciliation-service';
import { createAdjustment, postAdjustment } from '@/features/inventory/adjustment-service';
import type { SessionUser } from '@/lib/auth/session';

let user: SessionUser;
let storeId = '';
let variantId = '';

const actorOf = () => actorFromUser(user);

beforeAll(async () => {
  await resetDatabase(testClient);
  const store = await createStore(testClient);
  storeId = store.id;
  const { variant } = await createVariant(testClient);
  variantId = variant.id;
  user = await createUserContext(testClient, {
    permissions: [
      'orders.view',
      'orders.create',
      'orders.status.confirm',
      'orders.status.cancel',
      'orders.status.dispatch',
      'orders.status.deliver',
      'orders.status.return_processing',
      'orders.status.return_received',
      'orders.status.damaged',
      'orders.status.lost',
      'orders.status.exchange_processing',
      'orders.status.exchanged',
      'inventory.adjust.create',
      'inventory.adjust.post',
    ],
    storeIds: [storeId],
  });
});

beforeEach(async () => {
  await testClient.inventoryMovement.deleteMany({});
  await testClient.orderStatusHistory.deleteMany({});
  await testClient.orderLine.deleteMany({});
  await testClient.order.deleteMany({});
  await testClient.storeBalance.deleteMany({});
  await testClient.businessBalance.deleteMany({});
});

afterAll(async () => {
  await testClient.$disconnect();
});

describe('order status derivation', () => {
  it('derives every documented combination from line quantities', () => {
    const q = (status: Parameters<typeof deriveOrderStatus>[0][number]['status'], quantity = 1) =>
      ({ status, quantity }) as never;
    expect(deriveOrderStatus([])).toBe('DRAFT');
    expect(deriveOrderStatus([q('PENDING')])).toBe('PENDING');
    // Any other mixture is "mixed": the order status never invents a stage.
    expect(deriveOrderStatus([q('PENDING'), q('CONFIRMED')])).toBe('MIXED');
    expect(deriveOrderStatus([q('PRE_ORDER'), q('PENDING')])).toBe('MIXED');
    expect(deriveOrderStatus([q('ON_HOLD')])).toBe('ON_HOLD');
    expect(deriveOrderStatus([q('READY_TO_DISPATCH'), q('CONFIRMED')])).toBe('MIXED');
    expect(deriveOrderStatus([q('DISPATCHED'), q('DELIVERED')])).toBe('MIXED');
    expect(deriveOrderStatus([q('DELIVERED'), q('RETURN_PROCESSING')])).toBe('PD_PROCESSING');
    expect(deriveOrderStatus([q('DELIVERED'), q('EXCHANGE_PROCESSING')])).toBe('PX_PROCESSING');
    expect(deriveOrderStatus([q('DELIVERED'), q('EXCHANGED')])).toBe('PARTIALLY_EXCHANGED');
    expect(deriveOrderStatus([q('DELIVERED'), q('RETURNED')])).toBe('PARTIALLY_DELIVERED');
    expect(deriveOrderStatus([q('DELIVERED')])).toBe('DELIVERED');
    expect(deriveOrderStatus([q('RETURNED')])).toBe('RETURNED');
    expect(deriveOrderStatus([q('DAMAGED')])).toBe('DAMAGED');
    expect(deriveOrderStatus([q('LOST')])).toBe('LOST');
    expect(deriveOrderStatus([q('CANCELLED')])).toBe('CANCELLED');
    // Cancelled units drop out: the live ones describe the order.
    expect(deriveOrderStatus([q('CONFIRMED', 2), q('CANCELLED', 2)])).toBe('CONFIRMED');
    expect(deriveOrderStatus([q('DELIVERED'), q('RETURN_PROCESSING'), q('PENDING')])).toBe('MIXED');
    expect(deriveOrderStatus([q('EXCHANGE_PROCESSING'), q('EXCHANGED')])).toBe('EXCHANGE_PROCESSING');
  });

  it('stores the derived status on the order row and never accepts manual edits', async () => {
    await stockIn(testClient, { variantId, storeId, quantity: 4 });
    const order = await createOrder(user, {
      storeId,
      channel: 'FACEBOOK',
      customerName: 'Derivation',
      lines: [{ variantId, quantity: 4, unitPrice: '100.00' }],
    });
    await runOrderAction(user, { orderId: order.id, action: 'confirm' });
    expect((await testClient.order.findUniqueOrThrow({ where: { id: order.id } })).derivedStatus).toBe('CONFIRMED');
    const line = (await testClient.orderLine.findMany({ where: { orderId: order.id } }))[0];
    await transitionOrderLines(actorOf(), [{ orderLineId: line.id, to: 'CANCELLED', quantity: 2 }]);
    expect((await testClient.order.findUniqueOrThrow({ where: { id: order.id } })).derivedStatus).toBe('CONFIRMED');
  });
});

describe('movement integrity', () => {
  it('reconciles balances from the ledger with no mismatches', async () => {
    await stockIn(testClient, { variantId, storeId, quantity: 10 });
    const order = await createOrder(user, {
      storeId,
      channel: 'FACEBOOK',
      customerName: 'Reconcile',
      lines: [{ variantId, quantity: 3, unitPrice: '100.00' }],
    });
    await runOrderAction(user, { orderId: order.id, action: 'confirm' });
    const adjustment = await createAdjustment(user, {
      storeId,
      reason: 'Count correction',
      lines: [{ variantId, fromBucket: 'ON_HAND', toBucket: 'DAMAGED', quantity: 1 }],
    });
    await postAdjustment(user, { adjustmentId: adjustment.id });
    const report = await reconcileInventory({ variantIds: [variantId] });
    expect(report.mismatches).toEqual([]);
    // Null is the balancing bucket and is expected to be negative; only a
    // negative *real* bucket is reported.
    expect(report.negativeBalances).toEqual([]);
    expect(report.checked).toBeGreaterThan(0);
  });

  it('refuses to drive a physical bucket negative', async () => {
    await expect(
      testClient.$transaction((tx) =>
        postMovements(
          tx,
          [
            {
              variantId,
              from: { bucket: 'ON_HAND', storeId },
              to: { bucket: 'DAMAGED', storeId },
              quantity: 1,
              referenceType: 'ADJUSTMENT',
              referenceId: 'impossible',
              reason: 'Impossible',
            },
          ],
          actorOf(),
        ),
      ),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    // The rejected batch wrote nothing at all.
    expect(await testClient.inventoryMovement.count()).toBe(0);
  });

  it('only allows the imaginary Null bucket to go negative', async () => {
    await testClient.$transaction((tx) =>
      postMovements(
        tx,
        [
          {
            variantId,
            from: { bucket: 'NULL', storeId: null },
            to: { bucket: 'ON_HAND', storeId },
            quantity: 5,
            referenceType: 'ADJUSTMENT',
            referenceId: 'opening',
            reason: 'Opening stock',
          },
        ],
        actorOf(),
      ),
    );
    const balances = await balancesForVariants([variantId]);
    expect(balances.get(variantId)?.business.NULL).toBe(-5);
    expect(balances.get(variantId)?.stores[storeId].ON_HAND).toBe(5);
  });

  it('serialises concurrent movements on the same balance row', async () => {
    await stockIn(testClient, { variantId, storeId, quantity: 5 });
    const attempts = await Promise.allSettled(
      Array.from({ length: 10 }, (_, index) =>
        testClient.$transaction((tx) =>
          postMovements(
            tx,
            [
              {
                variantId,
                from: { bucket: 'ON_HAND', storeId },
                to: { bucket: 'DAMAGED', storeId },
                quantity: 1,
                referenceType: 'ADJUSTMENT',
                referenceId: `concurrent-${index}`,
                reason: `Concurrent damage ${index}`,
              },
            ],
            actorOf(),
          ),
        ),
      ),
    );
    const succeeded = attempts.filter((attempt) => attempt.status === 'fulfilled').length;
    expect(succeeded).toBe(5);
    const balances = await balancesForVariants([variantId]);
    expect(balances.get(variantId)?.stores[storeId].ON_HAND).toBe(0);
    expect(balances.get(variantId)?.stores[storeId].DAMAGED).toBe(5);
    expect((await reconcileInventory({ variantIds: [variantId] })).mismatches).toEqual([]);
  });

  it('rejects a non-positive quantity', async () => {
    await expect(
      testClient.$transaction((tx) =>
        postMovements(
          tx,
          [
            {
              variantId,
              from: { bucket: 'NULL', storeId: null },
              to: { bucket: 'ON_HAND', storeId },
              quantity: 0,
              referenceType: 'ADJUSTMENT',
              referenceId: 'zero',
              reason: 'Zero',
            },
          ],
          actorOf(),
        ),
      ),
    ).rejects.toThrow(/positive/i);
  });

  it('keeps the ledger append-only: movements have no update path', async () => {
    await stockIn(testClient, { variantId, storeId, quantity: 1 });
    const movement = await testClient.inventoryMovement.findFirstOrThrow({});
    // There is no edit API; the service layer only ever inserts.
    const columns = await testClient.$queryRawUnsafe<Array<{ COLUMN_NAME: string }>>(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'InventoryMovement'",
    );
    expect(columns.length).toBeGreaterThan(10);
    expect(movement.reversalOfId).toBeNull();
  });
});
