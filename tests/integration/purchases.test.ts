import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { applyMovements } from '@/features/inventory/server';
import { cancelPurchase, completePurchase, correctPurchaseReceipt, createPurchase, deletePurchaseReceipt, editPurchase, editPurchaseReceipt, getPurchaseDetail, listPurchases, receivePurchase, recordExtraReceived, updatePurchase } from '@/features/purchases/server';
import { pendingOf } from '@/features/purchases/shared';
import { attributeImageMap, resolveStockItemImage } from '@/features/catalogue/shared';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let receiver: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;

async function makeProduct(title: string, cost: string | null = '500.00'): Promise<string> {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title,
    baseSku: unique('PUR').toUpperCase(),
    productType: 'VARIANT',
    categoryId: category.id,
    brandId: null,
    description: null,
    sellingPrice: '800.00',
    discountPrice: null,
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [],
    variants: [{ sku: unique('PVAR').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '800.00', cost, isActive: true }],
  });
  return (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
}

beforeAll(async () => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  const store = await createStore(prisma);
  storeId = store.id;
  receiver = await createUserContext(prisma, {
    permissions: ['purchases.view', 'purchases.create', 'purchases.receive', 'purchases.complete', 'purchases.edit'],
    storeIds: [storeId],
  });
  stockItemId = await makeProduct(unique('Purchased item'));
});

const basePurchase = () => ({
  storeId,
  purchaseDate: '',
  vendorId: null,
  vendorName: 'Acme Supply',
  vendorContactPerson: null,
  vendorPhone: null,
  vendorEmail: null,
  vendorAddress: null,
  invoiceNo: 'INV-1',
  declaredTotal: '10000.00',
  extraCharge: '250.00',
  note: null,
  lines: [{ stockItemId, quantity: 10, unitCost: '500.00' }],
  idempotencyKey: unique('purchase-create'),
});

/** Receives a quantity against the purchase's only line, at the purchase's store. */
async function receive(purchaseId: string, quantity: number, options: { unitCost?: string | null } = {}) {
  const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId } });
  return receivePurchase(receiver, {
    purchaseId,
    receivedAt: '',
    note: null,
    lines: [{ purchaseLineId: line.id, quantity, unitCost: options.unitCost ?? '500.00' }],
    idempotencyKey: unique('rcv'),
  });
}

/**
 * Reads one bucket for the fixture item. In air and Lost in air belong to the
 * store that ordered the goods (policy §1, §3.2), so the default store is right
 * for every bucket; Null has no balance at all.
 */
async function bucket(name: 'AVAILABLE' | 'IN_AIR' | 'LOST_IN_AIR' | 'COMPLETE' | 'DAMAGED', store: string = storeId) {
  const row = await prisma.inventoryBalance.findFirst({
    where: { stockItemId, bucket: name, storeId: store },
    select: { quantity: true },
  });
  return row?.quantity ?? 0;
}

describe('purchase documents', () => {
  it('assigns sequential document numbers and opens PENDING, putting the order In air', async () => {
    const second_item = await makeProduct(unique('other'));
    const first = await createPurchase(admin, basePurchase());
    const second = await createPurchase(admin, { ...basePurchase(), lines: [{ stockItemId: second_item, quantity: 1, unitCost: '1.00' }] });
    expect(first.code).toMatch(/^PUR-\d{6}$/);
    expect(second.code).toMatch(/^PUR-\d{6}$/);
    expect(Number(second.code.slice(4))).toBe(Number(first.code.slice(4)) + 1);

    const purchase = await prisma.purchase.findUniqueOrThrow({ where: { id: first.id }, select: { status: true } });
    expect(purchase.status).toBe('PENDING');
    // Policy §1/§3.2: ordered units leave Null and wait In air at the purchase's store.
    expect(await bucket('IN_AIR')).toBe(10);
    expect(await bucket('AVAILABLE')).toBe(0);
  });

  it('rejects duplicate items in one purchase', async () => {
    await expect(
      createPurchase(admin, {
        ...basePurchase(),
        lines: [
          { stockItemId, quantity: 1, unitCost: '1.00' },
          { stockItemId, quantity: 2, unitCost: '1.00' },
        ],
      }),
    ).rejects.toThrow(/appears twice/i);
  });

  it('is idempotent: a repeated create with the same key never duplicates stock documents', async () => {
    const key = `purchase-${unique('idem')}`;
    const first = await createPurchase(admin, { ...basePurchase(), idempotencyKey: key });
    await expect(createPurchase(admin, { ...basePurchase(), idempotencyKey: key })).rejects.toThrow(/already submitted/i);
    expect(await prisma.purchase.count({ where: { id: first.id } })).toBe(1);
  });

  it('drops variants left at zero instead of saving empty lines', async () => {
    const second = await makeProduct(unique('Zero variant'));
    const purchase = await createPurchase(admin, {
      ...basePurchase(),
      lines: [
        { stockItemId, quantity: 3, unitCost: '500.00' },
        { stockItemId: second, quantity: 0, unitCost: '400.00' },
      ],
    });
    const lines = await prisma.purchaseLine.findMany({ where: { purchaseId: purchase.id } });
    expect(lines).toHaveLength(1);
    expect(lines[0]?.orderedQuantity).toBe(3);
  });

  it('rejects a purchase where every variant sits at zero', async () => {
    await expect(
      createPurchase(admin, { ...basePurchase(), lines: [{ stockItemId, quantity: 0, unitCost: null }] }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('falls back to the variant cost when none is typed, without rewriting it', async () => {
    const purchase = await createPurchase(admin, {
      ...basePurchase(),
      lines: [{ stockItemId, quantity: 2, unitCost: null }],
    });
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id }, select: { unitCost: true } });
    expect(line.unitCost?.toFixed(2)).toBe('500.00');

    // A typed cost is recorded on the document and never rewrites the item's cost.
    await createPurchase(admin, { ...basePurchase(), lines: [{ stockItemId, quantity: 1, unitCost: '999.00' }] });
    const stockItem = await prisma.stockItem.findUniqueOrThrow({ where: { id: stockItemId }, select: { currentCost: true } });
    expect(stockItem.currentCost?.toFixed(2)).toBe('500.00');
  });

  it('does not accept hidden purchase costs on create, edit, or receipt actions', async () => {
    const purchase = await createPurchase(receiver, {
      ...basePurchase(),
      lines: [{ stockItemId, quantity: 10, unitCost: '999.00' }],
    });
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    expect(line.unitCost?.toFixed(2)).toBe('500.00');

    await editPurchase(receiver, {
      purchaseId: purchase.id,
      expectedVersion: (await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { version: true } })).version,
      lines: [{ id: line.id, stockItemId, quantity: 10, unitCost: '1.00' }],
    });
    expect((await prisma.purchaseLine.findUniqueOrThrow({ where: { id: line.id }, select: { unitCost: true } })).unitCost?.toFixed(2)).toBe('500.00');

    const receipt = await receivePurchase(receiver, {
      purchaseId: purchase.id,
      receivedAt: '',
      note: null,
      lines: [{ purchaseLineId: line.id, quantity: 2, unitCost: '1.00' }],
    });
    expect((await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: receipt.receiptId } })).unitCost.toFixed(2)).toBe('500.00');
  });
});

describe('purchase headers', () => {
  it('edits the header of a pending purchase and bumps the version', async () => {
    const { id } = await createPurchase(admin, basePurchase());
    const before = await prisma.purchase.findUniqueOrThrow({ where: { id } });
    await updatePurchase(admin, {
      purchaseId: id,
      expectedVersion: before.version,
      purchaseDate: before.purchaseDate.toISOString().slice(0, 10),
      vendorId: null,
      vendorName: 'Renamed Supplier',
      vendorContactPerson: null,
      vendorPhone: null,
      vendorEmail: null,
      vendorAddress: null,
      invoiceNo: 'INV-NEW',
      declaredTotal: null,
      extraCharge: null,
      note: null,
    });
    const after = await prisma.purchase.findUniqueOrThrow({ where: { id } });
    expect(after.vendorName).toBe('Renamed Supplier');
    expect(after.invoiceNo).toBe('INV-NEW');
    expect(after.version).toBe(before.version + 1);
  });

  it('preserves declared totals when a user without cost visibility edits other fields', async () => {
    const { id } = await createPurchase(admin, basePurchase());
    const before = await prisma.purchase.findUniqueOrThrow({ where: { id } });
    await updatePurchase(receiver, {
      purchaseId: id,
      expectedVersion: before.version,
      purchaseDate: before.purchaseDate.toISOString().slice(0, 10),
      vendorId: null,
      vendorName: 'Supplier updated without cost access',
      vendorContactPerson: null,
      vendorPhone: null,
      vendorEmail: null,
      vendorAddress: null,
      invoiceNo: null,
      declaredTotal: null,
      extraCharge: null,
      note: null,
    });
    const after = await prisma.purchase.findUniqueOrThrow({ where: { id } });
    expect(after.declaredTotal?.toFixed(2)).toBe('10000.00');
    expect(after.extraCharge?.toFixed(2)).toBe('250.00');
  });

  it('clears optional vendor fields when they are emptied', async () => {
    const { id } = await createPurchase(admin, basePurchase());
    const before = await prisma.purchase.findUniqueOrThrow({ where: { id } });
    await updatePurchase(admin, {
      purchaseId: id,
      expectedVersion: before.version,
      purchaseDate: before.purchaseDate.toISOString().slice(0, 10),
      vendorId: null,
      vendorName: null,
      vendorContactPerson: null,
      vendorPhone: null,
      vendorEmail: null,
      vendorAddress: null,
      invoiceNo: null,
      declaredTotal: null,
      extraCharge: null,
      note: null,
    });
    const after = await prisma.purchase.findUniqueOrThrow({ where: { id } });
    expect(after.vendorName).toBeNull();
    expect(after.invoiceNo).toBeNull();
  });

  it('refuses to edit a completed purchase', async () => {
    const { id } = await createPurchase(admin, basePurchase());
    await completePurchase(admin, { purchaseId: id, reason: 'supplier never shipped', idempotencyKey: unique('complete') });
    const row = await prisma.purchase.findUniqueOrThrow({ where: { id } });
    await expect(
      updatePurchase(admin, {
        purchaseId: id,
        expectedVersion: row.version,
        purchaseDate: row.purchaseDate.toISOString().slice(0, 10),
        vendorId: null,
        vendorName: null,
        vendorContactPerson: null,
        vendorPhone: null,
        vendorEmail: null,
        vendorAddress: null,
        invoiceNo: null,
        declaredTotal: null,
        extraCharge: null,
        note: null,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  });
});

describe('receiving', () => {
  it('receives stock from In air to Available and records the receipt cost without touching catalogue cost', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const costReceiver = await createUserContext(prisma, { permissions: ['purchases.receive', 'costs.view'], storeIds: [storeId] });
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    const receipt = await receivePurchase(costReceiver, {
      purchaseId: purchase.id,
      receivedAt: '',
      note: null,
      lines: [{ purchaseLineId: line.id, quantity: 10, unitCost: '520.00' }],
    });
    expect(receipt.code).toMatch(/^RCV-\d{6}$/);

    expect(await bucket('AVAILABLE')).toBe(10);
    expect(await bucket('IN_AIR')).toBe(0);
    /*
     * Policy §3.4: every unit arriving does not close the purchase. Status stays
     * derived (nothing is pending → Partially received) until someone completes
     * it explicitly.
     */
    const updated = await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true } });
    expect(updated.status).toBe('PARTIALLY_RECEIVED');

    const receiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: receipt.receiptId } });
    expect(receiptLine.unitCost.toString()).toBe('520');
    expect(receiptLine.lineTotal.toString()).toBe('5200');
    expect(receiptLine.isExtraReceived).toBe(false);
    // Catalogue cost is manual only.
    const stockItem = await prisma.stockItem.findUniqueOrThrow({ where: { id: stockItemId }, select: { currentCost: true } });
    expect(stockItem.currentCost?.toString()).toBe('500');

    const movement = await prisma.inventoryMovement.findFirstOrThrow({ where: { receiptLineId: receiptLine.id, movementType: 'PURCHASE_RECEIPT' } });
    expect(movement.referenceNumber).toBe(purchase.code);
    expect(movement.purchaseLineId).toBe(receiptLine.purchaseLineId);
    expect(movement.receiptLineId).toBe(receiptLine.id);
    expect(movement.sourceBucket).toBe('IN_AIR');
    expect(movement.destinationBucket).toBe('AVAILABLE');
  });

  it('uses the planned line cost when a receiver without cost visibility submits no cost', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    const receipt = await receivePurchase(receiver, {
      purchaseId: purchase.id,
      receivedAt: '',
      note: null,
      lines: [{ purchaseLineId: line.id, quantity: 2 }],
    });
    const receiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: receipt.receiptId } });
    expect(receiptLine.unitCost.toString()).toBe('500');
    expect(receiptLine.lineTotal.toString()).toBe('1000');
  });

  it('supports partial receipts and keeps the purchase PARTIALLY_RECEIVED', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    await receive(purchase.id, 4);
    expect((await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true } })).status).toBe('PARTIALLY_RECEIVED');
    expect(await bucket('AVAILABLE')).toBe(4);
    expect(await bucket('IN_AIR')).toBe(6);

    await receive(purchase.id, 6);
    expect((await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true } })).status).toBe('PARTIALLY_RECEIVED');
    expect(await bucket('AVAILABLE')).toBe(10);
    expect(await bucket('IN_AIR')).toBe(0);
    expect(await prisma.purchaseReceipt.count({ where: { purchaseId: purchase.id } })).toBe(2);
  });

  it('always receives at the store recorded at creation, never another store', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const otherStore = await createStore(prisma);
    const multi = await createUserContext(prisma, {
      permissions: ['purchases.receive'],
      storeIds: [storeId, otherStore.id],
    });
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    /*
     * Policy §3.2: there is no receiving-store input any more. Even a user who can
     * access the branch store receives into the purchase's store.
     */
    await receivePurchase(multi, {
      purchaseId: purchase.id,
      receivedAt: '',
      note: 'Delivered to the branch',
      lines: [{ purchaseLineId: line.id, quantity: 10, unitCost: '500.00' }],
      idempotencyKey: unique('rcv'),
    });
    expect(await bucket('AVAILABLE')).toBe(10);
    const otherBalance = await prisma.inventoryBalance.findFirst({
      where: { stockItemId, storeId: otherStore.id, bucket: 'AVAILABLE' },
      select: { quantity: true },
    });
    expect(otherBalance?.quantity ?? 0).toBe(0);
    const receipt = await prisma.purchaseReceipt.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    expect(receipt.storeId).toBe(storeId);
    // The order itself is In air at the purchase store, not business-wide.
    const inAir = await prisma.inventoryMovement.findFirstOrThrow({ where: { stockItemId, movementType: 'PURCHASE_ORDER' } });
    expect(inAir.destinationStoreId).toBe(storeId);
  });

  it('refuses a receipt above Pending and keeps extra received out of the order', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    // Policy §3.2: a receipt can never bring in more than the order still owes.
    await expect(receive(purchase.id, 12)).rejects.toMatchObject({ code: 'OVER_RECEIPT' });
    expect(await bucket('AVAILABLE')).toBe(0);

    // Extra received is a separate action with its own quantity (§3.3.2).
    await expect(
      recordExtraReceived(admin, { purchaseId: purchase.id, reason: 'supplier sent more', lines: [{ purchaseLineId: (await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } })).id, quantity: 2 }] }),
    ).rejects.toMatchObject({ code: 'PURCHASE_STILL_PENDING' });
  });

  it('rejects receiving more than ordered even when the line already has receipts', async () => {
    const purchase = await createPurchase(admin, { ...basePurchase(), lines: [{ stockItemId, quantity: 3, unitCost: '100.00' }] });
    await receive(purchase.id, 2, { unitCost: '100.00' });
    // Policy §3.2: never above Pending — surplus belongs in extra received.
    await expect(receive(purchase.id, 2, { unitCost: '100.00' })).rejects.toMatchObject({ code: 'OVER_RECEIPT' });
  });
});

describe('receipt item edits and soft deletion', () => {
  it('edits, adds, and removes receipt items with matching line quantities and ledger trace', async () => {
    const secondItem = await makeProduct(unique('Second receipt item'), '300.00');
    const purchase = await createPurchase(admin, {
      ...basePurchase(),
      lines: [
        { stockItemId, quantity: 10, unitCost: '500.00' },
        { stockItemId: secondItem, quantity: 10, unitCost: '300.00' },
      ],
    });
    const purchaseLines = await prisma.purchaseLine.findMany({ where: { purchaseId: purchase.id }, orderBy: { position: 'asc' } });
    const firstLine = purchaseLines[0]!;
    const secondLine = purchaseLines[1]!;
    const receipt = await receivePurchase(receiver, {
      purchaseId: purchase.id,
      receivedAt: '',
      note: null,
      lines: [{ purchaseLineId: firstLine.id, quantity: 4, unitCost: '500.00' }],
      idempotencyKey: unique('rcv-edit'),
    });
    const firstReceiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: receipt.receiptId, purchaseLineId: firstLine.id } });

    const costReceiver = await createUserContext(prisma, { permissions: ['purchases.receive', 'costs.view'], storeIds: [storeId] });
    await expect(editPurchaseReceipt(costReceiver, {
      purchaseId: purchase.id,
      receiptId: receipt.receiptId,
      reason: 'Corrected the count',
      lines: [{ purchaseLineId: firstLine.id, quantity: 5, unitCost: '999.00' }],
    })).rejects.toMatchObject({ code: 'RECEIPT_COST_HISTORICAL' });

    await editPurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      receiptId: receipt.receiptId,
      reason: 'Added the second variant',
      lines: [
        { purchaseLineId: firstLine.id, quantity: 5 },
        // A receiver without cost visibility cannot override this planned cost.
        { purchaseLineId: secondLine.id, quantity: 2, unitCost: '1.00' },
      ],
      idempotencyKey: unique('receipt-edit'),
    });
    const firstAfterAdd = await prisma.purchaseLine.findUniqueOrThrow({ where: { id: firstLine.id } });
    const secondAfterAdd = await prisma.purchaseLine.findUniqueOrThrow({ where: { id: secondLine.id } });
    expect(firstAfterAdd.receivedQuantity).toBe(5);
    expect(pendingOf(firstAfterAdd)).toBe(5);
    expect(secondAfterAdd.receivedQuantity).toBe(2);
    expect(pendingOf(secondAfterAdd)).toBe(8);
    const addedReceiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: receipt.receiptId, purchaseLineId: secondLine.id } });
    expect(addedReceiptLine.unitCost.toString()).toBe('300');
    expect(addedReceiptLine.lineTotal.toString()).toBe('600');
    expect((await prisma.purchaseReceiptLine.findUniqueOrThrow({ where: { id: firstReceiptLine.id } })).quantity).toBe(5);
    expect(await bucket('AVAILABLE')).toBe(5);
    expect((await prisma.inventoryBalance.findFirstOrThrow({ where: { stockItemId: secondItem, storeId, bucket: 'AVAILABLE' } })).quantity).toBe(2);

    await editPurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      receiptId: receipt.receiptId,
      reason: 'Removed duplicate variant count',
      lines: [{ purchaseLineId: firstLine.id, quantity: 3 }],
      idempotencyKey: unique('receipt-edit'),
    });
    const firstFinal = await prisma.purchaseLine.findUniqueOrThrow({ where: { id: firstLine.id } });
    const secondFinal = await prisma.purchaseLine.findUniqueOrThrow({ where: { id: secondLine.id } });
    expect(firstFinal.receivedQuantity).toBe(3);
    expect(pendingOf(firstFinal)).toBe(7);
    expect(secondFinal.receivedQuantity).toBe(0);
    expect(pendingOf(secondFinal)).toBe(10);
    expect(await bucket('AVAILABLE')).toBe(3);
    expect((await prisma.inventoryBalance.findFirstOrThrow({ where: { stockItemId: secondItem, storeId, bucket: 'AVAILABLE' } })).quantity).toBe(0);

    const removedLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: receipt.receiptId, purchaseLineId: secondLine.id } });
    expect(removedLine).toMatchObject({ quantity: 0, deletedById: receiver.id, deleteReason: 'Removed duplicate variant count' });
    const reversal = await prisma.inventoryMovement.findFirstOrThrow({ where: { receiptLineId: removedLine.id, reversesMovementId: { not: null } } });
    expect(reversal).toMatchObject({
      quantity: 2,
      purchaseLineId: secondLine.id,
      receiptLineId: removedLine.id,
      sourceBucket: 'AVAILABLE',
      destinationBucket: 'IN_AIR',
      actorId: receiver.id,
    });
    expect(reversal.reason).toContain('Removed duplicate variant count');
    const audit = await prisma.activityLog.findFirstOrThrow({ where: { action: 'PURCHASE_RECEIPT_ITEMS_EDITED', entityId: receipt.receiptId }, orderBy: { createdAt: 'desc' } });
    expect(audit).toMatchObject({ actorId: receiver.id, reason: 'Removed duplicate variant count' });
    expect(audit.afterData).toBeTruthy();

    await editPurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      receiptId: receipt.receiptId,
      reason: 'Restored deleted receipt item',
      lines: [
        { purchaseLineId: firstLine.id, quantity: 3 },
        { purchaseLineId: secondLine.id, quantity: 1 },
      ],
      idempotencyKey: unique('receipt-edit'),
    });
    const restoredLine = await prisma.purchaseReceiptLine.findUniqueOrThrow({ where: { id: removedLine.id } });
    expect(restoredLine).toMatchObject({ quantity: 1, deletedAt: null });
    expect(restoredLine.unitCost.toString()).toBe('300');
    expect((await prisma.purchaseLine.findUniqueOrThrow({ where: { id: secondLine.id } })).receivedQuantity).toBe(1);
    expect((await prisma.inventoryBalance.findFirstOrThrow({ where: { stockItemId: secondItem, storeId, bucket: 'AVAILABLE' } })).quantity).toBe(1);
  });

  it('soft-deletes a receipt, reverses its active quantity, and keeps its full history', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const receipt = await receive(purchase.id, 4);
    const receiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: receipt.receiptId } });
    const original = await prisma.inventoryMovement.findFirstOrThrow({ where: { receiptLineId: receiptLine.id, reversesMovementId: null } });

    const result = await deletePurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      receiptId: receipt.receiptId,
      reason: 'Duplicate entry was recorded',
      idempotencyKey: unique('receipt-delete'),
    });
    expect(result).toEqual({ reversed: 1, alreadyDeleted: false });
    expect(await bucket('AVAILABLE')).toBe(0);
    expect(await bucket('IN_AIR')).toBe(10);
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    expect(line.receivedQuantity).toBe(0);
    expect(pendingOf(line)).toBe(10);
    expect((await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true } })).status).toBe('PENDING');

    const savedReceipt = await prisma.purchaseReceipt.findUniqueOrThrow({ where: { id: receipt.receiptId } });
    expect(savedReceipt).toMatchObject({ deletedById: receiver.id, deleteReason: 'Duplicate entry was recorded' });
    expect(savedReceipt.deletedAt).toBeInstanceOf(Date);
    expect(await prisma.purchaseReceiptLine.count({ where: { id: receiptLine.id } })).toBe(1);
    const reversal = await prisma.inventoryMovement.findFirstOrThrow({ where: { reversesMovementId: original.id } });
    expect(reversal).toMatchObject({
      quantity: 4,
      purchaseLineId: receiptLine.purchaseLineId,
      receiptLineId: receiptLine.id,
      actorId: receiver.id,
      reversesMovementId: original.id,
    });
    expect(reversal.reason).toContain('Duplicate entry was recorded');

    const detail = await getPurchaseDetail(purchase.id, receiver);
    expect(detail.receipts).toHaveLength(1);
    expect(detail.receipts[0]!.deletedAt).toBeInstanceOf(Date);
    const activity = await prisma.activityLog.findFirstOrThrow({ where: { action: 'PURCHASE_RECEIPT_DELETED', entityId: receipt.receiptId } });
    expect(activity).toMatchObject({ actorId: receiver.id, reason: 'Duplicate entry was recorded' });
  });

  it('refuses receipt edits and deletion when Available cannot cover the reversals', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const receipt = await receive(purchase.id, 4);
    const receiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: receipt.receiptId } });
    await prisma.inventoryBalance.updateMany({ where: { stockItemId, storeId, bucket: 'AVAILABLE' }, data: { quantity: 1 } });

    await expect(editPurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      receiptId: receipt.receiptId,
      reason: 'Corrected the shipment count',
      lines: [],
    })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(editPurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      receiptId: receipt.receiptId,
      reason: 'Reduce the received count',
      lines: [{ purchaseLineId: (await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } })).id, quantity: 2 }],
    })).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    await expect(deletePurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      receiptId: receipt.receiptId,
      reason: 'Remove incorrect receipt',
      idempotencyKey: unique('receipt-delete'),
    })).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });

    expect((await prisma.purchaseReceipt.findUniqueOrThrow({ where: { id: receipt.receiptId } })).deletedAt).toBeNull();
    expect((await prisma.purchaseReceiptLine.findUniqueOrThrow({ where: { id: receiptLine.id } })).quantity).toBe(4);
    expect((await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } })).receivedQuantity).toBe(4);
    expect(await prisma.inventoryMovement.count({ where: { receiptLineId: receiptLine.id } })).toBe(1);
  });

  it('enforces receipt permissions and rejects edits on closed purchases', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const receipt = await receive(purchase.id, 4);
    const viewer = await createUserContext(prisma, { permissions: ['purchases.view'], storeIds: [storeId] });
    await expect(deletePurchaseReceipt(viewer, {
      purchaseId: purchase.id,
      receiptId: receipt.receiptId,
      reason: 'Unauthorized receipt removal',
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await completePurchase(admin, { purchaseId: purchase.id, reason: 'close before edit', idempotencyKey: unique('complete') });
    await expect(editPurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      receiptId: receipt.receiptId,
      reason: 'Late correction request',
      lines: [{ purchaseLineId: (await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } })).id, quantity: 3 }],
    })).rejects.toMatchObject({ code: 'INVALID_STATUS' });
    await expect(deletePurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      receiptId: receipt.receiptId,
      reason: 'Late removal request',
    })).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  });
});

describe('extra received (§3.3.2)', () => {
  async function purchaseLineId(purchaseId: string): Promise<string> {
    return (await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId } })).id;
  }

  it('accepts a surplus once everything arrived and keeps the order invariant intact', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    await receive(purchase.id, 10);
    const lineId = await purchaseLineId(purchase.id);

    const result = await recordExtraReceived(admin, {
      purchaseId: purchase.id,
      reason: 'Supplier shipped a spare carton',
      lines: [{ purchaseLineId: lineId, quantity: 2 }],
    });
    expect(result.total).toBe(2);

    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    // Ordered = Received + Pending + Lost still holds; extra sits outside it.
    expect(line.receivedQuantity).toBe(10);
    expect(pendingOf(line)).toBe(0);
    expect(line.extraReceivedQuantity).toBe(2);
    expect(await bucket('AVAILABLE')).toBe(12);

    // The surplus came from Null, because it was never part of the order.
    const extraReceiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { purchaseLineId: lineId, isExtraReceived: true } });
    const movement = await prisma.inventoryMovement.findFirstOrThrow({ where: { receiptLineId: extraReceiptLine.id, sourceBucket: 'NULL', destinationBucket: 'AVAILABLE' } });
    expect(extraReceiptLine.quantity).toBe(2);
    expect(movement.quantity).toBe(2);
    expect(movement.purchaseLineId).toBe(extraReceiptLine.purchaseLineId);
    expect(movement.referenceType).toBe('PURCHASE');
    expect(movement.reason).toContain('Extra received');
  });

  it('lowers extra received freely while Available covers it, and refuses when the stock is gone', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    await receive(purchase.id, 10);
    const lineId = await purchaseLineId(purchase.id);
    await recordExtraReceived(admin, { purchaseId: purchase.id, reason: 'surplus arrived', lines: [{ purchaseLineId: lineId, quantity: 3 }] });
    expect(await bucket('AVAILABLE')).toBe(13);

    await recordExtraReceived(admin, { purchaseId: purchase.id, reason: 'counted only one spare', lines: [{ purchaseLineId: lineId, quantity: -2 }] });
    expect(await bucket('AVAILABLE')).toBe(11);
    expect((await prisma.purchaseLine.findFirstOrThrow({ where: { id: lineId } })).extraReceivedQuantity).toBe(1);
    const extraReceiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { purchaseLineId: lineId, isExtraReceived: true } });
    const originalExtraMovement = await prisma.inventoryMovement.findFirstOrThrow({ where: { receiptLineId: extraReceiptLine.id, reversesMovementId: null } });
    const extraReversal = await prisma.inventoryMovement.findFirstOrThrow({ where: { reversesMovementId: originalExtraMovement.id } });
    expect(extraReversal).toMatchObject({
      quantity: 2,
      purchaseLineId: extraReceiptLine.purchaseLineId,
      receiptLineId: extraReceiptLine.id,
      sourceBucket: 'AVAILABLE',
      destinationBucket: 'NULL',
    });

    /*
     * Once the spare sold, Available no longer holds it. Reducing extra received
     * would have to dip Available below zero, which no source bucket may do (§6).
     */
    await prisma.inventoryBalance.updateMany({ where: { stockItemId, storeId, bucket: 'AVAILABLE' }, data: { quantity: 0 } });
    await expect(
      recordExtraReceived(admin, { purchaseId: purchase.id, reason: 'correcting the surplus', lines: [{ purchaseLineId: lineId, quantity: -1 }] }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    expect((await prisma.purchaseLine.findFirstOrThrow({ where: { id: lineId } })).extraReceivedQuantity).toBe(1);
  });

  it('works after Complete but not on a cancelled purchase', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    await receive(purchase.id, 10);
    await completePurchase(admin, { purchaseId: purchase.id, reason: 'closing', idempotencyKey: unique('complete') });
    const lineId = await purchaseLineId(purchase.id);
    await recordExtraReceived(admin, { purchaseId: purchase.id, reason: 'late spare', lines: [{ purchaseLineId: lineId, quantity: 1 }] });
    expect(await bucket('AVAILABLE')).toBe(11);

    const cancelled = await createPurchase(admin, basePurchase());
    await cancelPurchase(admin, { purchaseId: cancelled.id, reason: 'ordered by mistake', idempotencyKey: unique('cancel') });
    const cancelledLine = await purchaseLineId(cancelled.id);
    await expect(
      recordExtraReceived(admin, { purchaseId: cancelled.id, reason: 'late spare', lines: [{ purchaseLineId: cancelledLine, quantity: 1 }] }),
    ).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  });
});

describe('cancelling a purchase (§3.7)', () => {
  it('reverses the whole order back to Null and keeps the document', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    expect(await bucket('IN_AIR')).toBe(10);

    const result = await cancelPurchase(admin, { purchaseId: purchase.id, reason: 'ordered by mistake', idempotencyKey: unique('cancel') });
    expect(result.reversed).toBeGreaterThan(0);
    expect(await bucket('IN_AIR')).toBe(0);
    expect(await bucket('AVAILABLE')).toBe(0);

    const row = await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true, cancelledByName: true, cancelReason: true } });
    expect(row.status).toBe('CANCELLED');
    expect(row.cancelledByName).toBe(admin.name);
    expect(row.cancelReason).toContain('mistake');
    // History stays: the original order movement is still there.
    expect(await prisma.inventoryMovement.count({ where: { referenceType: 'PURCHASE', referenceId: purchase.id, reversesMovementId: null } })).toBe(1);
    expect(await prisma.inventoryMovement.count({ where: { referenceType: 'PURCHASE', referenceId: purchase.id, reversesMovementId: { not: null } } })).toBe(1);
  });

  it('cancels edited ordered quantities in reverse movement order', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    const version = async () => (await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { version: true } })).version;

    await editPurchase(admin, {
      purchaseId: purchase.id,
      expectedVersion: await version(),
      lines: [{ id: line.id, stockItemId: line.stockItemId, quantity: 6, unitCost: '500.00' }],
    });
    await editPurchase(admin, {
      purchaseId: purchase.id,
      expectedVersion: await version(),
      lines: [{ id: line.id, stockItemId: line.stockItemId, quantity: 8, unitCost: '500.00' }],
    });
    await receive(purchase.id, 3);

    await cancelPurchase(admin, { purchaseId: purchase.id, reason: 'supplier cancelled the edited order', idempotencyKey: unique('cancel') });

    expect(await bucket('AVAILABLE')).toBe(0);
    expect(await bucket('IN_AIR')).toBe(0);
    expect(await bucket('LOST_IN_AIR')).toBe(0);
    expect((await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true } })).status).toBe('CANCELLED');
  });

  it('nets partial receipt corrections before cancellation and keeps each reversal on its receipt line', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const receipt = await receive(purchase.id, 6);
    const receiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: receipt.receiptId } });
    const original = await prisma.inventoryMovement.findFirstOrThrow({
      where: { receiptLineId: receiptLine.id, sourceBucket: 'IN_AIR', destinationBucket: 'AVAILABLE' },
    });

    await correctPurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      reason: 'Two units were returned',
      lines: [{ receiptLineId: receiptLine.id, quantity: 2 }],
    });
    expect(await bucket('AVAILABLE')).toBe(4);
    expect(await bucket('IN_AIR')).toBe(6);

    await cancelPurchase(admin, { purchaseId: purchase.id, reason: 'supplier cancelled order', idempotencyKey: unique('cancel') });

    expect(await bucket('AVAILABLE')).toBe(0);
    expect(await bucket('IN_AIR')).toBe(0);
    const reversals = await prisma.inventoryMovement.findMany({ where: { reversesMovementId: original.id } });
    expect(reversals.map((movement) => movement.quantity).sort()).toEqual([2, 4]);
    expect(reversals.every((movement) => movement.receiptLineId === receiptLine.id && movement.purchaseLineId === receiptLine.purchaseLineId)).toBe(true);
  });

  it('cancels receipts corrected by the pre-reversal ledger format', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    await receive(purchase.id, 6);
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });

    // Prior releases recorded a direct Available → In air correction against the
    // purchase line. Preserve and net that existing history during cancellation.
    await prisma.$transaction(async (tx) => {
      await applyMovements(tx, [{
        stockItemId,
        sourceBucket: 'AVAILABLE',
        destinationBucket: 'IN_AIR',
        sourceStoreId: storeId,
        destinationStoreId: storeId,
        quantity: 2,
        type: 'PURCHASE_RECEIPT',
        referenceType: 'PURCHASE',
        referenceId: purchase.id,
        referenceNumber: purchase.code,
        purchaseLineId: line.id,
        reason: 'Legacy receipt correction',
      }]);
      await tx.purchaseLine.update({ where: { id: line.id }, data: { receivedQuantity: { decrement: 2 } } });
    });

    expect(await bucket('AVAILABLE')).toBe(4);
    expect(await bucket('IN_AIR')).toBe(6);
    await cancelPurchase(admin, { purchaseId: purchase.id, reason: 'supplier cancelled order', idempotencyKey: unique('cancel') });
    expect(await bucket('AVAILABLE')).toBe(0);
    expect(await bucket('IN_AIR')).toBe(0);
  });

  it('reverses receipts only while Available still covers them', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    await receive(purchase.id, 4);
    expect(await bucket('AVAILABLE')).toBe(4);

    // The received stock was sold: Available no longer holds it.
    await prisma.inventoryBalance.updateMany({ where: { stockItemId, storeId, bucket: 'AVAILABLE' }, data: { quantity: 0 } });
    await expect(
      cancelPurchase(admin, { purchaseId: purchase.id, reason: 'supplier pulled out', idempotencyKey: unique('cancel') }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    const row = await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true } });
    expect(row.status).not.toBe('CANCELLED');
  });

  it('is a no-op the second time and keeps In air consistent', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    await cancelPurchase(admin, { purchaseId: purchase.id, reason: 'first cancellation', idempotencyKey: unique('cancel') });
    const again = await cancelPurchase(admin, { purchaseId: purchase.id, reason: 'again', idempotencyKey: unique('cancel') });
    expect(again.reversed).toBe(0);
    expect(await bucket('IN_AIR')).toBe(0);
    expect(await prisma.inventoryMovement.count({ where: { referenceType: 'PURCHASE', referenceId: purchase.id } })).toBe(2);
  });
});

describe('editing an open purchase (§3.7)', () => {
  async function versionOf(purchaseId: string): Promise<number> {
    return (await prisma.purchase.findUniqueOrThrow({ where: { id: purchaseId }, select: { version: true } })).version;
  }

  it('posts ordered-quantity changes between Null and In air', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const lineId = (await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } })).id;

    await editPurchase(receiver, {
      purchaseId: purchase.id,
      expectedVersion: await versionOf(purchase.id),
      lines: [{ id: lineId, stockItemId, quantity: 14, unitCost: '520.00' }],
    });
    expect(await bucket('IN_AIR')).toBe(14);
    expect((await prisma.purchaseLine.findFirstOrThrow({ where: { id: lineId } })).orderedQuantity).toBe(14);

    // Policy §3.7: In air may go down, but never below received + lost.
    await receive(purchase.id, 3);
    expect(await bucket('IN_AIR')).toBe(11);
    await expect(
      editPurchase(receiver, {
        purchaseId: purchase.id,
        expectedVersion: await versionOf(purchase.id),
        lines: [{ id: lineId, stockItemId, quantity: 2, unitCost: '520.00' }],
      }),
    ).rejects.toMatchObject({ code: 'ORDERED_BELOW_HISTORY' });
  });

  it('adds and removes lines while nothing has been received', async () => {
    const extraItem = await makeProduct(unique('Added item'));
    const purchase = await createPurchase(admin, basePurchase());
    const lineId = (await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } })).id;

    await editPurchase(admin, {
      purchaseId: purchase.id,
      expectedVersion: await versionOf(purchase.id),
      lines: [
        { id: lineId, stockItemId, quantity: 10, unitCost: '500.00' },
        { id: null, stockItemId: extraItem, quantity: 5, unitCost: '300.00' },
      ],
    });
    expect(await prisma.purchaseLine.count({ where: { purchaseId: purchase.id } })).toBe(2);
    const addedLine = await prisma.inventoryMovement.findFirstOrThrow({ where: { stockItemId: extraItem, movementType: 'PURCHASE_ORDER' } });
    expect(addedLine.quantity).toBe(5);
    expect(addedLine.destinationStoreId).toBe(storeId);

    await editPurchase(admin, {
      purchaseId: purchase.id,
      expectedVersion: await versionOf(purchase.id),
      lines: [{ id: lineId, stockItemId, quantity: 10, unitCost: '500.00' }],
    });
    const retainedLines = await prisma.purchaseLine.findMany({
      where: { purchaseId: purchase.id },
      select: { id: true, stockItemId: true, orderedQuantity: true, receivedQuantity: true, lostQuantity: true },
    });
    expect(retainedLines).toHaveLength(2);
    expect(retainedLines.find((line) => line.id === lineId)).toMatchObject({ orderedQuantity: 10, receivedQuantity: 0, lostQuantity: 0 });
    const removedLine = retainedLines.find((line) => line.stockItemId === extraItem);
    expect(removedLine).toMatchObject({ orderedQuantity: 0, receivedQuantity: 0, lostQuantity: 0 });
    const release = await prisma.inventoryMovement.findFirstOrThrow({
      where: { purchaseLineId: removedLine!.id, reason: 'Purchase line removed; pending units released' },
      select: { sourceBucket: true, destinationBucket: true, quantity: true },
    });
    expect(release).toEqual({ sourceBucket: 'IN_AIR', destinationBucket: 'NULL', quantity: 5 });
  });

  it('refuses to remove a line that already has history, or to edit a closed purchase', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    await receive(purchase.id, 2);
    const lineId = (await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } })).id;
    await expect(
      editPurchase(admin, { purchaseId: purchase.id, expectedVersion: await versionOf(purchase.id), lines: [] }),
    ).rejects.toMatchObject({ code: 'LINE_HAS_HISTORY' });

    await completePurchase(admin, { purchaseId: purchase.id, reason: 'closing', idempotencyKey: unique('complete') });
    await expect(
      editPurchase(admin, {
        purchaseId: purchase.id,
        expectedVersion: await versionOf(purchase.id),
        lines: [{ id: lineId, stockItemId, quantity: 12, unitCost: '500.00' }],
      }),
    ).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  });
});

describe('receipt correction (§3.5)', () => {
  it('moves received units back Available → In air and makes them pending again', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const receipt = await receive(purchase.id, 6);
    const lineId = (await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } })).id;
    const receiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: receipt.receiptId } });

    const result = await correctPurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      reason: 'Two pairs went back to the supplier',
      lines: [{ receiptLineId: receiptLine.id, quantity: 2 }],
    });
    expect(result.total).toBe(2);
    expect(await bucket('AVAILABLE')).toBe(4);
    expect(await bucket('IN_AIR')).toBe(6);

    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { id: lineId } });
    expect(line.receivedQuantity).toBe(4);
    expect(pendingOf(line)).toBe(6);

    const originalMovement = await prisma.inventoryMovement.findFirstOrThrow({
      where: { receiptLineId: receiptLine.id, sourceBucket: 'IN_AIR', destinationBucket: 'AVAILABLE' },
    });
    const movement = await prisma.inventoryMovement.findFirstOrThrow({
      where: { receiptLineId: receiptLine.id, sourceBucket: 'AVAILABLE', destinationBucket: 'IN_AIR' },
    });
    expect(movement.quantity).toBe(2);
    expect(movement.reversesMovementId).toBe(originalMovement.id);
    expect(movement.sourceStoreId).toBe(storeId);
    expect(movement.destinationStoreId).toBe(storeId);
  });

  it('allows partial receipt reversals while preserving the original movement and receipt line', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const receipt = await receive(purchase.id, 5);
    const receiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: receipt.receiptId } });
    const original = await prisma.inventoryMovement.findFirstOrThrow({ where: { receiptLineId: receiptLine.id, reversesMovementId: null } });

    await correctPurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      reason: 'First partial correction',
      lines: [{ receiptLineId: receiptLine.id, quantity: 2 }],
    });
    await correctPurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      reason: 'Second partial correction',
      lines: [{ receiptLineId: receiptLine.id, quantity: 1 }],
    });

    const reversals = await prisma.inventoryMovement.findMany({ where: { reversesMovementId: original.id } });
    expect(reversals.map((movement) => movement.quantity).sort()).toEqual([1, 2]);
    expect(await prisma.inventoryMovement.findUniqueOrThrow({ where: { id: original.id } })).toMatchObject({
      quantity: 5,
      receiptLineId: receiptLine.id,
      reversesMovementId: null,
    });
    expect((await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } })).receivedQuantity).toBe(2);
    expect(await bucket('AVAILABLE')).toBe(2);

    const movementCount = await prisma.inventoryMovement.count({ where: { receiptLineId: receiptLine.id } });
    await expect(correctPurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      reason: 'Too much correction',
      lines: [{ receiptLineId: receiptLine.id, quantity: 3 }],
    })).rejects.toMatchObject({ code: 'RECEIPT_ALREADY_REVERSED' });
    expect(await prisma.inventoryMovement.count({ where: { receiptLineId: receiptLine.id } })).toBe(movementCount);
  });

  it('refuses to correct more than was received and needs Available to cover it', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const receipt = await receive(purchase.id, 4);
    const receiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: receipt.receiptId } });

    await expect(
      correctPurchaseReceipt(receiver, { purchaseId: purchase.id, reason: 'too many', lines: [{ receiptLineId: receiptLine.id, quantity: 5 }] }),
    ).rejects.toMatchObject({ code: 'INVALID_QUANTITY' });

    // Sent back after the stock was already sold: there is nothing Available to take back.
    await prisma.inventoryBalance.updateMany({ where: { stockItemId, storeId, bucket: 'AVAILABLE' }, data: { quantity: 1 } });
    await expect(
      correctPurchaseReceipt(receiver, { purchaseId: purchase.id, reason: 'stock already sold', lines: [{ receiptLineId: receiptLine.id, quantity: 2 }] }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
  });

  it('refuses once the purchase is complete', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const receipt = await receive(purchase.id, 4);
    await completePurchase(admin, { purchaseId: purchase.id, reason: 'closing', idempotencyKey: unique('complete') });
    const receiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: receipt.receiptId } });
    await expect(
      correctPurchaseReceipt(receiver, { purchaseId: purchase.id, reason: 'too late', lines: [{ receiptLineId: receiptLine.id, quantity: 1 }] }),
    ).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  });
});

describe('completing a purchase', () => {
  it('writes the remaining quantity off as Lost in air, exactly once', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    await receive(purchase.id, 4);
    const result = await completePurchase(admin, { purchaseId: purchase.id, reason: 'Two pairs went missing with the vendor', idempotencyKey: unique('complete') });
    expect(result).toMatchObject({ lost: 6, alreadyComplete: false });

    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    expect(pendingOf(line)).toBe(0);
    expect(line.lostQuantity).toBe(6);
    expect(await bucket('LOST_IN_AIR')).toBe(6);
    expect(await bucket('IN_AIR')).toBe(0);
    expect(await bucket('AVAILABLE')).toBe(4);
    const row = await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true, completedByName: true } });
    expect(row.status).toBe('COMPLETE');
    expect(row.completedByName).toBe(admin.name);

    // A second completion is a harmless no-op.
    const again = await completePurchase(admin, { purchaseId: purchase.id, reason: 'again', idempotencyKey: unique('complete') });
    expect(again).toMatchObject({ lost: 0, alreadyComplete: true });
    expect(await bucket('LOST_IN_AIR')).toBe(6);
  });

  it('requires the purchases.complete permission', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const viewer = await createUserContext(prisma, { permissions: ['purchases.view'], storeIds: [storeId] });
    await expect(completePurchase(viewer, { purchaseId: purchase.id, reason: 'no permission' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('refuses to receive against a completed purchase', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    await completePurchase(admin, { purchaseId: purchase.id, reason: 'Vendor cancellation accepted', idempotencyKey: unique('complete') });
    await expect(receive(purchase.id, 1)).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  });
});

describe('purchase lists and detail', () => {
  it('filters by vendor and status and reports line counts', async () => {
    const vendor = await prisma.supplier.create({ data: { code: unique('SUP').toUpperCase(), name: unique('Vendor') } });
    const vendorPurchase = await createPurchase(admin, { ...basePurchase(), vendorId: vendor.id, vendorName: vendor.name });
    await createPurchase(admin, basePurchase());
    await completePurchase(admin, { purchaseId: vendorPurchase.id, reason: 'Vendor never shipped', idempotencyKey: unique('complete') });

    const byVendor = await listPurchases({ vendorId: vendor.id, page: 1, pageSize: 10 });
    expect(byVendor.total).toBe(1);
    expect(byVendor.rows[0]?.code).toBe(vendorPurchase.code);
    expect(byVendor.rows[0]?._count.lines).toBe(1);

    const complete = await listPurchases({ status: 'COMPLETE', page: 1, pageSize: 10 });
    expect(complete.rows.map((row) => row.code)).toEqual([vendorPurchase.code]);
  });

  it('returns vendor snapshot, opaque line counts and receipts in the detail', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    await receive(purchase.id, 4);
    const detail = await getPurchaseDetail(purchase.id);
    expect(detail.vendorName).toBe('Acme Supply');
    expect(detail.invoiceNo).toBe('INV-1');
    expect(detail.declaredTotal?.toFixed(2)).toBe('10000.00');
    expect(detail.lines[0]).toMatchObject({ orderedQuantity: 10, receivedQuantity: 4, lostQuantity: 0 });
    expect(detail.lines[0]!.unitCost?.toFixed(2)).toBe('500.00');
    expect(detail.receipts).toHaveLength(1);
    expect(detail.receipts[0]!.lines[0]!.quantity).toBe(4);
  });
});

describe('variant purchases', () => {
  it('receives into the specific variant stock item', async () => {
    const category = await createCategory(prisma);
    const colour = await createAttribute(prisma, 'Colour', ['Black', 'Navy']);
    const { id } = await createProduct(admin, {
      title: unique('Variant purchase'),
      baseSku: unique('VP').toUpperCase(),
      productType: 'VARIANT',
      categoryId: category.id,
      brandId: null,
      description: null,
      sellingPrice: '1500.00',
      discountPrice: null,
      lowStockThreshold: null,
      isFeatured: false,
      primaryImage: null,
      images: [],
      seoTitle: null,
      seoDescription: null,
      attributeIds: [colour.id],
      variants: [
        { sku: unique('VPB').toUpperCase(), label: null, attributeValueIds: { [colour.id]: colour.values[0]!.id }, sellingPrice: '1500.00', cost: '900.00', isActive: true },
        { sku: unique('VPN').toUpperCase(), label: null, attributeValueIds: { [colour.id]: colour.values[1]!.id }, sellingPrice: '1500.00', cost: '900.00', isActive: true },
      ],
    });
    const items = await prisma.stockItem.findMany({ where: { productId: id }, orderBy: { createdAt: 'asc' } });
    const navy = items.find((item) => item.variantLabel === 'Navy')!;
    const purchase = await createPurchase(admin, {
      ...basePurchase(),
      lines: [{ stockItemId: navy.id, quantity: 5, unitCost: '880.00' }],
    });
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    await receivePurchase(receiver, {
      purchaseId: purchase.id,
      receivedAt: '',
      note: null,
      lines: [{ purchaseLineId: line.id, quantity: 5, unitCost: '880.00' }],
      idempotencyKey: unique('rcv'),
    });

    const balances = await prisma.inventoryBalance.findMany({ where: { storeId, bucket: 'AVAILABLE' }, select: { stockItemId: true, quantity: true } });
    expect(balances).toHaveLength(1);
    expect(balances[0]?.stockItemId).toBe(navy.id);
    expect(balances[0]?.quantity).toBe(5);
  });
});

describe('purchase detail images', () => {
  it('uses the inherited image ladder and retains legacy stock-item images', async () => {
    const category = await createCategory(prisma);
    const colour = await createAttribute(prisma, 'Colour', ['Black']);
    const { id: productId } = await createProduct(admin, {
      title: unique('Purchase image'),
      baseSku: unique('PIMG').toUpperCase(),
      productType: 'VARIANT',
      categoryId: category.id,
      brandId: null,
      description: null,
      sellingPrice: '800.00',
      discountPrice: null,
      lowStockThreshold: null,
      isFeatured: false,
      primaryImage: null,
      images: [],
      seoTitle: null,
      seoDescription: null,
      attributeIds: [colour.id],
      variants: [{
        sku: unique('PIMGB').toUpperCase(),
        label: null,
        attributeValueIds: { [colour.id]: colour.values[0]!.id },
        sellingPrice: '800.00',
        cost: null,
        isActive: true,
        imageUrl: null,
      }],
    });
    const item = await prisma.stockItem.findFirstOrThrow({ where: { productId } });
    const legacyImage = 'https://cdn/purchase-legacy.jpg';
    await prisma.stockItem.update({ where: { id: item.id }, data: { imageUrl: legacyImage } });
    const purchase = await createPurchase(admin, {
      ...basePurchase(),
      lines: [{ stockItemId: item.id, quantity: 1, unitCost: '100.00' }],
    });

    const detail = await getPurchaseDetail(purchase.id);
    const line = detail.lines[0]!;
    const imageUrl = resolveStockItemImage({
      stockItemImage: line.stockItem.imageUrl,
      variant: line.stockItem.variant
        ? {
            imageUrl: line.stockItem.variant.imageUrl,
            attributeValueIds: line.stockItem.variant.attributes.map((attribute) => attribute.attributeValueId),
          }
        : null,
      attributeImages: attributeImageMap(line.stockItem.product.attributes),
      productImage: line.stockItem.product.primaryImage,
    });
    expect(imageUrl).toBe(legacyImage);
  });
});

describe('getPurchaseDetail authorization (§6 single-read fold)', () => {
  it('keeps not-found-before-forbidden precedence after folding the scope read into the detail read', async () => {
    const purchase = await createPurchase(admin, basePurchase());

    // Unknown id: NOT_FOUND wins even for a user scoped elsewhere (the
    // previous preliminary read checked existence before store access too).
    await expect(getPurchaseDetail('no-such-purchase', receiver)).rejects.toMatchObject({ code: 'NOT_FOUND' });

    // Existing purchase in a store the caller cannot access: FORBIDDEN.
    const otherStore = await createStore(prisma, unique('Elsewhere'));
    const outsider = await createUserContext(prisma, { permissions: ['purchases.view'], storeIds: [otherStore.id] });
    await expect(getPurchaseDetail(purchase.id, outsider)).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // The store's own user and the trusted no-user read both succeed.
    expect((await getPurchaseDetail(purchase.id, receiver)).storeId).toBe(storeId);
    expect((await getPurchaseDetail(purchase.id)).id).toBe(purchase.id);
  });
});
