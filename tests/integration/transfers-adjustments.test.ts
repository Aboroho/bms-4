import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/service';
import { getAvailability } from '@/features/inventory/service';
import { createAdjustment, deleteAdjustmentDraft, getAdjustment, listAdjustments, reverseAdjustment, updateAdjustmentDraft } from '@/features/inventory/adjustments';
import { createTransfer, getTransferDetail, listTransfers, reverseTransfer } from '@/features/inventory/transfers';
import { withTransaction } from '@/lib/db-utils';

/*
 * Store transfers (§4) and inventory adjustments (§5).
 *
 * A transfer is one self-balancing movement per line (Source On hand → Destination
 * On hand, both stores on the same row). An adjustment is a document that posts
 * its movements in one transaction and is only ever corrected by a reversal. A
 * posted document is never edited, so its ledger stays explainable.
 */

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
    variants: [{ sku: unique('TRFV').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: price, cost: '600.00', isActive: true }],
  });
  return (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
}

async function stockIn(storeId: string, quantity: number, itemId = stockItemId): Promise<void> {
  await withTransaction(async (tx) => {
    const { applyMovements } = await import('@/features/inventory/service');
    await applyMovements(tx, [{
      stockItemId: itemId,
      sourceBucket: 'NULL',
      destinationBucket: 'ON_HAND',
      destinationStoreId: storeId,
      quantity,
      type: 'PURCHASE_RECEIPT',
      referenceType: 'PURCHASE',
      referenceId: unique('opening'),
      reason: 'Opening stock for a transfer test',
    }], { actorId: admin.id, actorName: admin.name });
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
  it('posts both legs at once, so the stock is at the destination immediately', async () => {
    const { id, code } = await createTransfer(admin, draftInput(4));
    expect(code).toMatch(/^TR-/);

    expect(await balance(storeA)).toMatchObject({ onHand: 6 });
    expect(await balance(storeB)).toMatchObject({ onHand: 4 });

    const transfer = await prisma.transfer.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    expect(transfer.status).toBe('POSTED');
    expect(transfer.postedByName).toBe(admin.name);
    expect(transfer.lines[0]).toMatchObject({ quantity: 4, snapshotSku: expect.any(String) });

    /*
     * Policy §4.2: one movement per line, both stores on the same self-balancing
     * row. Nothing routes through Null, so a transfer can never create or destroy
     * stock.
     */
    const movements = await prisma.inventoryMovement.findMany({
      where: { referenceType: 'TRANSFER', referenceId: id },
      orderBy: { id: 'asc' },
      select: { movementType: true, sourceBucket: true, destinationBucket: true, sourceStoreId: true, destinationStoreId: true, quantity: true },
    });
    expect(movements).toEqual([
      { movementType: 'INVENTORY_TRANSFER', sourceBucket: 'ON_HAND', destinationBucket: 'ON_HAND', sourceStoreId: storeA, destinationStoreId: storeB, quantity: 4 },
    ]);

    // The single movement is recorded against the line so a reversal can find it.
    const line = await prisma.transferLine.findFirstOrThrow({ where: { transferId: id } });
    expect(Array.isArray(line.movementIds) ? (line.movementIds as string[]).length : 0).toBe(1);
    const movement = await prisma.inventoryMovement.findFirstOrThrow({ where: { referenceType: 'TRANSFER', referenceId: id } });
    expect(movement.transferLineId).toBe(line.id);
  });

  it('refuses to transfer more than the origin holds and writes nothing', async () => {
    await expect(createTransfer(admin, draftInput(20))).rejects.toMatchObject({
      code: 'INSUFFICIENT_STOCK',
      message: expect.stringMatching(/Not enough stock in On hand/i),
    });
    /*
     * The wasm engine has no transactions, so this harness cannot prove the roll
     * back; what it can prove is that no posted document and no second movement
     * survive, because the transfer is refused before anything is committed.
     */
    expect(await prisma.transfer.count({ where: { status: 'POSTED' } })).toBe(0);
    expect(await prisma.inventoryMovement.count({ where: { referenceType: 'TRANSFER' } })).toBe(0);
    expect(await balance(storeA)).toMatchObject({ onHand: 10 });
    expect(await balance(storeB)).toMatchObject({ onHand: 0 });
  });

  it('reverses a posted transfer and restores both stores', async () => {
    const { id } = await createTransfer(admin, draftInput(3));
    expect(await balance(storeA)).toMatchObject({ onHand: 7 });

    await reverseTransfer(admin, { transferId: id, reason: 'Van never left the depot' });
    expect(await balance(storeA)).toMatchObject({ onHand: 10 });
    expect(await balance(storeB)).toMatchObject({ onHand: 0 });

    const reversal = await prisma.transfer.findUniqueOrThrow({ where: { id } });
    expect(reversal).toMatchObject({ status: 'REVERSED', reversalReason: 'Van never left the depot', reversedByName: admin.name });
    const reversalMovements = await prisma.inventoryMovement.findMany({ where: { referenceType: 'TRANSFER', referenceId: id, movementType: 'REVERSAL' } });
    // §4.4: one compensating movement, Destination On hand → Source On hand.
    expect(reversalMovements).toHaveLength(1);
    expect(reversalMovements[0]).toMatchObject({ sourceStoreId: storeB, destinationStoreId: storeA, sourceBucket: 'ON_HAND', destinationBucket: 'ON_HAND' });
    expect(reversalMovements[0]!.reversesMovementId).not.toBeNull();

    await expect(reverseTransfer(admin, { transferId: id, reason: 'Again please' })).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  });

  it('refuses a same-store transfer, duplicate lines and a missing reason', async () => {
    await expect(createTransfer(admin, { ...draftInput(1), toStoreId: storeA })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(
      createTransfer(admin, { ...draftInput(1), lines: [{ stockItemId, quantity: 1 }, { stockItemId, quantity: 2 }] }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });

    const { id } = await createTransfer(admin, draftInput(1));
    await expect(reverseTransfer(admin, { transferId: id, reason: 'oops' })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('enforces transfer permissions and store scope', async () => {
    const clerk = await createUserContext(prisma, { permissions: ['transfers.view'], storeIds: [storeA, storeB] });
    await expect(createTransfer(clerk, draftInput(1))).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const halfScoped = await createUserContext(prisma, { permissions: ['transfers.create'], storeIds: [storeA] });
    await expect(createTransfer(halfScoped, draftInput(1))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('lists transfers by store, status and sku', async () => {
    const first = await createTransfer(admin, draftInput(2));
    const second = await createTransfer(admin, { ...draftInput(1), toStoreId: storeC });
    await reverseTransfer(admin, { transferId: second.id, reason: 'Sent to the wrong branch' });

    const all = await listTransfers({ storeId: storeA, page: 1, pageSize: 10 });
    expect(all.total).toBe(2);

    const posted = await listTransfers({ storeId: storeA, status: 'POSTED', page: 1, pageSize: 10 });
    expect(posted.rows.map((row) => row.id)).toEqual([first.id]);

    const bySku = await listTransfers({ storeId: null, q: (await prisma.stockItem.findUniqueOrThrow({ where: { id: stockItemId } })).sku, page: 1, pageSize: 10 });
    expect(bySku.total).toBe(2);

    const detail = await getTransferDetail(first.id);
    expect(detail).toMatchObject({ code: first.code, status: 'POSTED' });
    expect(detail.lines).toHaveLength(1);
  });

  it('keeps the business-wide total unchanged across a transfer and never writes a Null balance', async () => {
    // Policy §1: Null is a black hole with no balance row at all.
    const nullRows = await prisma.inventoryBalance.count({ where: { stockItemId, bucket: 'NULL' } });
    expect(nullRows).toBe(0);

    await createTransfer(admin, draftInput(4));
    const total = await prisma.inventoryBalance.aggregate({ where: { stockItemId, bucket: { in: ['ON_HAND', 'BOOKED'] } }, _sum: { quantity: true } });
    expect(total._sum.quantity).toBe(10);
    expect(await prisma.inventoryBalance.count({ where: { stockItemId, bucket: 'NULL' } })).toBe(0);
  });
});

describe('inventory adjustments', () => {
  const adjustment = (overrides: Partial<Parameters<typeof createAdjustment>[1]> = {}) => ({
    storeId: storeA,
    reasonKind: 'FOUND' as const,
    reason: 'Found three pairs behind the shelf',
    lines: [{ stockItemId, sourceBucket: 'NULL' as const, destinationBucket: 'ON_HAND' as const, quantity: 3 }],
    post: true,
    ...overrides,
  });

  it('increases stock with a document number and a ledger row', async () => {
    const { code, status } = await createAdjustment(admin, adjustment());
    expect(code).toMatch(/^ADJ-/);
    expect(status).toBe('POSTED');
    expect(await balance(storeA)).toMatchObject({ onHand: 13 });

    const movement = await prisma.inventoryMovement.findFirstOrThrow({ where: { movementType: 'INVENTORY_ADJUSTMENT', referenceType: 'ADJUSTMENT' } });
    expect(movement).toMatchObject({ sourceBucket: 'NULL', destinationBucket: 'ON_HAND', quantity: 3, destinationAfter: 13, destinationStoreId: storeA });

    const doc = await prisma.inventoryAdjustment.findFirstOrThrow({ where: { code } });
    expect(doc).toMatchObject({ status: 'POSTED', reasonKind: 'FOUND', postedByName: admin.name });
  });

  it('marks stock damaged and recovers it, as two of the five policy types', async () => {
    // §5.3 mark damaged: On hand → Damaged.
    await createAdjustment(admin, adjustment({
      reasonKind: 'WRITE_OFF',
      reason: 'Damaged pairs thrown away after inspection',
      lines: [{ stockItemId, sourceBucket: 'ON_HAND', destinationBucket: 'DAMAGED', quantity: 4 }],
    }));
    expect(await balance(storeA)).toMatchObject({ onHand: 6, damaged: 4 });

    // §5.3 recover damaged: Damaged → On hand.
    await createAdjustment(admin, adjustment({
      reasonKind: 'DAMAGE_RECOVERY',
      reason: 'Inspection found them sellable after all',
      lines: [{ stockItemId, sourceBucket: 'DAMAGED', destinationBucket: 'ON_HAND', quantity: 4 }],
    }));
    expect(await balance(storeA)).toMatchObject({ onHand: 10, damaged: 0 });

    const movements = await prisma.inventoryMovement.findMany({ where: { movementType: 'INVENTORY_ADJUSTMENT' }, orderBy: { id: 'asc' } });
    expect(movements).toHaveLength(2);
    expect(movements[0]).toMatchObject({ sourceBucket: 'ON_HAND', destinationBucket: 'DAMAGED', quantity: 4 });
    // A recover is a move between buckets, never a quantity change (§6).
    expect(movements[1]).toMatchObject({ sourceBucket: 'DAMAGED', destinationBucket: 'ON_HAND', quantity: 4, destinationAfter: 10 });
  });

  it('refuses to touch workflow buckets (Booked, In air, Complete) from an ordinary adjustment', async () => {
    // Policy §5.3: orders own Booked/Outgoing transit/Complete; purchases own In air/Lost in air.
    await expect(
      createAdjustment(admin, adjustment({
        lines: [{ stockItemId, sourceBucket: 'ON_HAND', destinationBucket: 'BOOKED', quantity: 1 }],
      })),
    ).rejects.toMatchObject({ code: 'WORKFLOW_BUCKET_LOCKED' });
    await expect(
      createAdjustment(admin, adjustment({
        lines: [{ stockItemId, sourceBucket: 'IN_AIR', destinationBucket: 'ON_HAND', quantity: 1 }],
      })),
    ).rejects.toMatchObject({ code: 'WORKFLOW_BUCKET_LOCKED' });

    // The override holder may draft an explicit "other correction"; a colleague
    // approves it (§5.4), and only then do the units move.
    const supervisor = await createUserContext(prisma, {
      permissions: ['inventory.adjust', 'inventory.override'],
      storeIds: [storeA],
    });
    const { approveAdjustment } = await import('@/features/inventory/adjustments');
    const draft = await createAdjustment(supervisor, adjustment({
      reasonKind: 'OTHER',
      reason: 'Operations corrected the booking by hand',
      post: false,
      lines: [{ stockItemId, sourceBucket: 'ON_HAND', destinationBucket: 'BOOKED', quantity: 2 }],
    }));
    const approver = await createUserContext(prisma, {
      // Posting is where the stock moves, so the workflow-bucket authority is
      // checked on the person who posts as well as the person who drafted (§5.3).
      permissions: ['inventory.adjust', 'inventory.adjust.approve', 'inventory.override'],
      storeIds: [storeA],
    });
    await approveAdjustment(approver, draft.id);
    expect(await balance(storeA)).toMatchObject({ onHand: 8, booked: 2 });
    const doc = await prisma.inventoryAdjustment.findUniqueOrThrow({ where: { id: draft.id } });
    expect(doc).toMatchObject({ status: 'POSTED', reasonKind: 'OTHER', approvedByName: approver.name });
  });

  it('never lets the creator approve their own adjustment', async () => {
    // Approval is the second pair of eyes (§5.4).
    const adjuster = await createUserContext(prisma, {
      permissions: ['inventory.adjust', 'inventory.adjust.approve'],
      storeIds: [storeA],
    });
    const draft = await createAdjustment(adjuster, adjustment({ post: false }));
    const { approveAdjustment } = await import('@/features/inventory/adjustments');
    await expect(approveAdjustment(adjuster, draft.id)).rejects.toMatchObject({ code: 'SELF_APPROVAL' });

    // A colleague posts it and is recorded as the approver.
    const colleague = await createUserContext(prisma, {
      permissions: ['inventory.adjust', 'inventory.adjust.approve'],
      storeIds: [storeA],
    });
    await approveAdjustment(colleague, draft.id);
    const posted = await prisma.inventoryAdjustment.findUniqueOrThrow({ where: { id: draft.id } });
    expect(posted.status).toBe('POSTED');
    expect(posted.approvedByName).toBe(colleague.name);
    expect(posted.createdByName).toBe(adjuster.name);
    expect(posted.approvedById).not.toBe(posted.createdById);
  });

  it('blocks a decrease beyond stock and leaves no partial document', async () => {
    const draft = await createAdjustment(admin, adjustment({
      post: false,
      reasonKind: 'STOCK_COUNT',
      reason: 'Monthly count found a shortfall',
      lines: [{ stockItemId, sourceBucket: 'ON_HAND', destinationBucket: 'NULL', quantity: 12 }],
    }));
    const { postAdjustment } = await import('@/features/inventory/adjustments');
    await expect(postAdjustment(admin, draft.id)).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    expect(await balance(storeA)).toMatchObject({ onHand: 10 });
    expect((await getAdjustment(draft.id)).status).toBe('DRAFT');
    expect(await prisma.inventoryMovement.count({ where: { movementType: 'INVENTORY_ADJUSTMENT' } })).toBe(0);
  });

  it('reverses a posted adjustment and refuses to reverse it twice', async () => {
    const created = await createAdjustment(admin, adjustment());
    expect(await balance(storeA)).toMatchObject({ onHand: 13 });

    const reversal = await reverseAdjustment(admin, { adjustmentId: created.id, reason: 'The count was wrong' });
    expect(reversal.code).toMatch(/^ADJ-/);
    expect(await balance(storeA)).toMatchObject({ onHand: 10 });

    const original = await prisma.inventoryAdjustment.findUniqueOrThrow({ where: { id: created.id } });
    expect(original.status).toBe('REVERSED');
    const reversalDoc = await prisma.inventoryAdjustment.findUniqueOrThrow({ where: { id: reversal.reversalId } });
    expect(reversalDoc).toMatchObject({ status: 'POSTED', reversesAdjustmentId: created.id });

    await expect(reverseAdjustment(admin, { adjustmentId: created.id, reason: 'One more time' })).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  });

  it('validates quantity, reason detail, bucket pairs and store scope', async () => {
    const line = (overrides: Partial<{ quantity: number; sourceBucket: 'ON_HAND'; destinationBucket: 'DAMAGED' }> = {}) => ({
      stockItemId,
      sourceBucket: 'ON_HAND' as const,
      destinationBucket: 'DAMAGED' as const,
      quantity: 1,
      ...overrides,
    });
    await expect(createAdjustment(admin, adjustment({ lines: [line({ quantity: 0 })] }))).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(createAdjustment(admin, adjustment({ reason: 'oops' }))).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(
      createAdjustment(admin, adjustment({ lines: [{ stockItemId, sourceBucket: 'ON_HAND', destinationBucket: 'ON_HAND', quantity: 1 }] })),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(createAdjustment(admin, adjustment({ lines: [] }))).rejects.toMatchObject({ code: 'VALIDATION' });

    const outsider = await createUserContext(prisma, { permissions: ['inventory.adjust'], storeIds: [storeB] });
    await expect(createAdjustment(outsider, adjustment())).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('edits and deletes a draft without touching the ledger (§5.4)', async () => {
    const draft = await createAdjustment(admin, adjustment({ post: false, lines: [{ stockItemId, sourceBucket: 'NULL', destinationBucket: 'ON_HAND', quantity: 2 }] }));
    expect(await balance(storeA)).toMatchObject({ onHand: 10 });
    const row = await prisma.inventoryAdjustment.findUniqueOrThrow({ where: { id: draft.id }, select: { version: true } });

    await updateAdjustmentDraft(admin, {
      adjustmentId: draft.id,
      expectedVersion: row.version,
      reasonKind: 'FOUND',
      reason: 'Recount found five pairs',
      lines: [{ stockItemId, sourceBucket: 'NULL', destinationBucket: 'ON_HAND', quantity: 5 }],
    });
    const lines = await prisma.inventoryAdjustmentLine.findMany({ where: { adjustmentId: draft.id } });
    expect(lines).toHaveLength(1);
    expect(lines[0]!.quantity).toBe(5);
    // Editing a draft still writes no movement.
    expect(await prisma.inventoryMovement.count({ where: { referenceType: 'ADJUSTMENT', referenceId: draft.id } })).toBe(0);

    await deleteAdjustmentDraft(admin, draft.id);
    expect(await prisma.inventoryAdjustment.count({ where: { id: draft.id } })).toBe(0);
    expect(await balance(storeA)).toMatchObject({ onHand: 10 });

    // A posted adjustment is history: it cannot be edited or deleted.
    const posted = await createAdjustment(admin, adjustment());
    const postedRow = await prisma.inventoryAdjustment.findUniqueOrThrow({ where: { id: posted.id }, select: { version: true } });
    await expect(
      updateAdjustmentDraft(admin, {
        adjustmentId: posted.id,
        expectedVersion: postedRow.version,
        reasonKind: 'FOUND',
        reason: 'Try to change posted history',
        lines: [{ stockItemId, sourceBucket: 'NULL', destinationBucket: 'ON_HAND', quantity: 1 }],
      }),
    ).rejects.toMatchObject({ code: 'INVALID_STATUS' });
    await expect(deleteAdjustmentDraft(admin, posted.id)).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  });

  it('lists adjustments by store, status and text', async () => {
    const posted = await createAdjustment(admin, adjustment({ reason: 'Stock found in the van' }));
    await createAdjustment(admin, adjustment({ post: false, reason: 'Pending recount' }));

    expect((await listAdjustments({ storeId: storeA, page: 1, pageSize: 10 })).total).toBe(2);
    expect((await listAdjustments({ storeId: storeA, status: 'POSTED', page: 1, pageSize: 10 })).rows.map((row) => row.id)).toEqual([posted.id]);
    expect((await listAdjustments({ storeId: storeA, q: 'van', page: 1, pageSize: 10 })).rows.map((row) => row.code)).toEqual([posted.code]);
    expect((await listAdjustments({ storeId: storeB, page: 1, pageSize: 10 })).total).toBe(0);
    // A draft can be listed by status and never shows as posted.
    expect((await listAdjustments({ storeId: storeA, status: 'DRAFT', page: 1, pageSize: 10 })).rows.every((row) => row.status === 'DRAFT')).toBe(true);
  });
});
