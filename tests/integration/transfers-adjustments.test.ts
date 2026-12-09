import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/service';
import { applyStockMovements, getAvailability } from '@/features/inventory/service';
import { createAdjustment } from '@/features/inventory/adjustments';
import { cancelTransfer, createTransfer, getTransferDetail, receiveTransfer, sendTransfer, updateTransfer } from '@/features/inventory/transfers';
import { withTransaction } from '@/lib/db-utils';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeA: string;
let storeB: string;
let storeC: string;
let stockItemId: string;

async function makeProduct(title: string, price = '1000.00'): Promise<string> {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title,
    baseSku: unique('TRF').toUpperCase(),
    productType: 'REGULAR',
    categoryId: category.id,
    brandId: null,
    description: null,
    sellingPrice: price,
    discountPrice: null,
    purchaseCost: '600.00',
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [],
    variants: [],
  });
  return (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
}

async function stockIn(storeId: string, quantity: number, itemId = stockItemId): Promise<void> {
  await withTransaction(async (tx) => {
    await applyStockMovements(tx, [{ stockItemId: itemId, storeId, bucket: 'SELLABLE', quantity, type: 'PURCHASE_RECEIPT' }], {
      actorId: admin.id,
      actorName: admin.name,
    });
  });
}

async function balance(storeId: string, itemId = stockItemId) {
  return (await getAvailability(storeId, [itemId])).get(itemId)!;
}

beforeAll(async () => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isAdministrator: true });
  storeA = (await createStore(prisma, 'Main branch')).id;
  storeB = (await createStore(prisma, 'Second branch')).id;
  storeC = (await createStore(prisma, 'Third branch')).id;
  stockItemId = await makeProduct(unique('Transferable'));
  await stockIn(storeA, 10);
});

const draftInput = (quantity = 4) => ({
  fromStoreId: storeA,
  toStoreId: storeB,
  note: 'Restocking',
  lines: [{ stockItemId, quantity }],
  idempotencyKey: unique('transfer'),
});

describe('transfers', () => {
  it('creates a draft that moves no stock, then sends and receives it', async () => {
    const { id, code } = await createTransfer(admin, draftInput(4));
    expect(code).toMatch(/^TR-/);
    expect(await balance(storeA)).toMatchObject({ onHand: 10 });
    expect(await balance(storeB)).toMatchObject({ onHand: 0 });

    const draft = await prisma.transfer.findUniqueOrThrow({ where: { id } });
    await sendTransfer(admin, { transferId: id, expectedVersion: draft.version, sendNote: 'Van 1' });
    expect(await balance(storeA)).toMatchObject({ onHand: 6, reserved: 0 });
    expect(await balance(storeB)).toMatchObject({ onHand: 0 });
    const inTransit = await prisma.transfer.findUniqueOrThrow({ where: { id } });
    expect(inTransit.status).toBe('IN_TRANSIT');

    await receiveTransfer(admin, { transferId: id, expectedVersion: inTransit.version, receiveNote: 'All good' });
    expect(await balance(storeA)).toMatchObject({ onHand: 6 });
    expect(await balance(storeB)).toMatchObject({ onHand: 4 });
    const received = await prisma.transfer.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    expect(received.status).toBe('RECEIVED');
    expect(received.lines[0].receivedQuantity).toBe(4);

    const movements = await prisma.inventoryMovement.findMany({ where: { referenceType: 'Transfer' }, orderBy: { createdAt: 'asc' } });
    expect(movements.map((movement) => [movement.movementType, movement.storeId, movement.quantity])).toEqual([
      ['TRANSFER_OUT', storeA, -4],
      ['TRANSFER_IN', storeB, 4],
    ]);
  });

  it('records shortfalls on receive and only stocks what arrived', async () => {
    const { id } = await createTransfer(admin, draftInput(5));
    const draft = await prisma.transfer.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    await sendTransfer(admin, { transferId: id, expectedVersion: draft.version });
    const sent = await prisma.transfer.findUniqueOrThrow({ where: { id } });

    await receiveTransfer(admin, {
      transferId: id,
      expectedVersion: sent.version,
      lines: [{ lineId: draft.lines[0].id, receivedQuantity: 3 }],
    });
    expect(await balance(storeB)).toMatchObject({ onHand: 3 });
    const line = await prisma.transferLine.findFirstOrThrow({ where: { transferId: id } });
    expect(line).toMatchObject({ quantity: 5, receivedQuantity: 3 });
    const activity = await prisma.activityLog.findFirstOrThrow({ where: { action: 'TRANSFER_RECEIVED', entityId: id } });
    expect(JSON.stringify(activity.afterData)).toContain('3/5');
  });

  it('refuses to send without enough stock and leaves the transfer in draft', async () => {
    const { id } = await createTransfer(admin, draftInput(20));
    const draft = await prisma.transfer.findUniqueOrThrow({ where: { id } });
    await expect(sendTransfer(admin, { transferId: id, expectedVersion: draft.version })).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    const still = await prisma.transfer.findUniqueOrThrow({ where: { id } });
    expect(still.status).toBe('DRAFT');
    expect(await balance(storeA)).toMatchObject({ onHand: 10 });
  });

  it('rejects a stale version and a received transfer being cancelled', async () => {
    const { id } = await createTransfer(admin, draftInput(2));
    const draft = await prisma.transfer.findUniqueOrThrow({ where: { id } });
    await expect(sendTransfer(admin, { transferId: id, expectedVersion: draft.version + 5 })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });

    await sendTransfer(admin, { transferId: id, expectedVersion: draft.version });
    const sent = await prisma.transfer.findUniqueOrThrow({ where: { id } });
    await receiveTransfer(admin, { transferId: id, expectedVersion: sent.version });
    const received = await prisma.transfer.findUniqueOrThrow({ where: { id } });
    await expect(cancelTransfer(admin, { transferId: id, expectedVersion: received.version, reason: 'Too late' })).rejects.toMatchObject({
      code: 'ALREADY_RECEIVED',
    });
  });

  it('returns in-transit stock to the origin when cancelled, and never moves goods for a draft', async () => {
    const inTransit = await createTransfer(admin, draftInput(3));
    const inTransitRow = await prisma.transfer.findUniqueOrThrow({ where: { id: inTransit.id } });
    await sendTransfer(admin, { transferId: inTransit.id, expectedVersion: inTransitRow.version });
    expect(await balance(storeA)).toMatchObject({ onHand: 7 });
    const sent = await prisma.transfer.findUniqueOrThrow({ where: { id: inTransit.id } });
    await cancelTransfer(admin, { transferId: inTransit.id, expectedVersion: sent.version, reason: 'Van broke down' });
    expect(await balance(storeA)).toMatchObject({ onHand: 10 });
    expect(await balance(storeB)).toMatchObject({ onHand: 0 });

    const draftOnly = await createTransfer(admin, { ...draftInput(1), toStoreId: storeC });
    const draftRow = await prisma.transfer.findUniqueOrThrow({ where: { id: draftOnly.id } });
    await cancelTransfer(admin, { transferId: draftOnly.id, expectedVersion: draftRow.version, reason: 'Not needed' });
    expect(await balance(storeA)).toMatchObject({ onHand: 10 });
    expect(await balance(storeC)).toMatchObject({ onHand: 0 });
  });

  it('refuses a same-store transfer and duplicate lines', async () => {
    await expect(createTransfer(admin, { ...draftInput(1), toStoreId: storeA })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(createTransfer(admin, { ...draftInput(1), lines: [{ stockItemId, quantity: 1 }, { stockItemId, quantity: 2 }] })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
  });
});

describe('inventory adjustments', () => {
  it('increases stock with a document number and ledger row', async () => {
    const { code } = await createAdjustment(admin, {
      storeId: storeA,
      stockItemId,
      bucket: 'SELLABLE',
      direction: 1,
      quantity: 3,
      reasonKind: 'FOUND',
      reason: 'Found three pairs behind the shelf',
    });
    expect(code).toMatch(/^ADJ-/);
    expect(await balance(storeA)).toMatchObject({ onHand: 13 });
    const movement = await prisma.inventoryMovement.findFirstOrThrow({ where: { referenceType: 'InventoryAdjustment' } });
    expect(movement).toMatchObject({ movementType: 'ADJUSTMENT_IN', quantity: 3, balanceAfter: 13 });
    const doc = await prisma.inventoryAdjustment.findFirstOrThrow({ where: { code } });
    expect(doc).toMatchObject({ onHandBefore: 10, onHandAfter: 13, reasonKind: 'FOUND' });
  });

  it('blocks a decrease beyond stock unless an administrator override is set', async () => {
    await expect(
      createAdjustment(admin, {
        storeId: storeA,
        stockItemId,
        bucket: 'SELLABLE',
        direction: -1,
        quantity: 12,
        reasonKind: 'STOCK_COUNT',
        reason: 'Monthly count found a shortfall',
      }),
    ).rejects.toMatchObject({ code: 'RESERVED_EXCEEDS' });

    // The override now requires an explicit reason (spec 4.3).
    await expect(
      createAdjustment(admin, {
        storeId: storeA,
        stockItemId,
        bucket: 'SELLABLE',
        direction: -1,
        quantity: 12,
        reasonKind: 'STOCK_COUNT',
        reason: 'Monthly count found a shortfall',
        allowNegative: true,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });

    const { code } = await createAdjustment(admin, {
      storeId: storeA,
      stockItemId,
      bucket: 'SELLABLE',
      direction: -1,
      quantity: 12,
      reasonKind: 'STOCK_COUNT',
      reason: 'Monthly count found a shortfall',
      allowNegative: true,
      overrideReason: 'Counted twice; the goods are genuinely missing',
    });
    expect(await balance(storeA)).toMatchObject({ onHand: -2 });
    const doc = await prisma.inventoryAdjustment.findFirstOrThrow({ where: { code } });
    expect(doc.isOverride).toBe(true);
    const activity = await prisma.activityLog.findFirstOrThrow({ where: { action: 'STOCK_ADJUSTED_OVERRIDE' } });
    expect(activity.entityRef).toBe(code);
  });

  it('writes a damage write-off movement when removing damaged stock', async () => {
    await withTransaction(async (tx) => {
      await applyStockMovements(tx, [{ stockItemId, storeId: storeA, bucket: 'DAMAGED', quantity: 4, type: 'INSPECTION_DAMAGE' }], {});
    });
    await createAdjustment(admin, {
      storeId: storeA,
      stockItemId,
      bucket: 'DAMAGED',
      direction: -1,
      quantity: 4,
      reasonKind: 'WRITE_OFF',
      reason: 'Damaged pairs thrown away after inspection',
    });
    const movement = await prisma.inventoryMovement.findFirstOrThrow({ where: { movementType: 'DAMAGE_WRITE_OFF' } });
    expect(movement).toMatchObject({ bucket: 'DAMAGED', quantity: -4 });
    expect(await balance(storeA)).toMatchObject({ onHand: 10, damaged: 0 });
  });

  it('validates quantity, reason detail and the override scope', async () => {
    const base = {
      storeId: storeA,
      stockItemId,
      bucket: 'SELLABLE' as const,
      direction: 1 as const,
      reasonKind: 'FOUND' as const,
      reason: 'Found extra stock',
    };
    await expect(createAdjustment(admin, { ...base, quantity: 0 })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(createAdjustment(admin, { ...base, quantity: 1, reason: 'oops' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(createAdjustment(admin, { ...base, quantity: 1, reasonKind: 'OTHER', reason: 'too short' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(
      createAdjustment(admin, { ...base, direction: -1, quantity: 1, reasonKind: 'LOST', allowNegative: true }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });
});

describe('draft transfer editing (spec 4.5)', () => {
  it('rewrites a draft and bumps the version', async () => {
    const { id } = await createTransfer(admin, {
      fromStoreId: storeA,
      toStoreId: storeB,
      note: 'first draft',
      lines: [{ stockItemId, quantity: 2 }],
      idempotencyKey: unique('transfer'),
    });
    const before = await getTransferDetail(id);
    await updateTransfer(admin, {
      transferId: id,
      expectedVersion: before.version,
      fromStoreId: storeA,
      toStoreId: storeB,
      note: 'edited draft',
      lines: [{ stockItemId, quantity: 4 }],
    });
    const after = await getTransferDetail(id);
    expect(after.note).toBe('edited draft');
    expect(after.lines).toHaveLength(1);
    expect(after.lines[0].quantity).toBe(4);
    expect(after.version).toBe(before.version + 1);
  });

  it('refuses to edit a transfer that is already in transit', async () => {
    // Stock must exist before it can be sent.
    await withTransaction(async (tx) => {
      await applyStockMovements(tx, [{ stockItemId, storeId: storeA, bucket: 'SELLABLE', quantity: 10, type: 'ADJUSTMENT_IN' }], {});
    });
    const { id } = await createTransfer(admin, {
      fromStoreId: storeA,
      toStoreId: storeB,
      note: null,
      lines: [{ stockItemId, quantity: 2 }],
      idempotencyKey: unique('transfer'),
    });
    const draft = await getTransferDetail(id);
    await sendTransfer(admin, { transferId: id, expectedVersion: draft.version });
    const inTransit = await getTransferDetail(id);
    await expect(
      updateTransfer(admin, {
        transferId: id,
        expectedVersion: inTransit.version,
        fromStoreId: storeA,
        toStoreId: storeB,
        note: 'too late',
        lines: [{ stockItemId, quantity: 1 }],
      }),
    ).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });
});
