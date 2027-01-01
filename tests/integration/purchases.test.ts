import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { cancelPurchase, completePurchase, confirmPurchaseReceipt, correctPurchaseReceipt, createPurchase, deletePurchaseReceipt, editPurchase, editPurchaseReceipt, getPurchaseDetail, listPurchases, receivePurchase, recordExtraReceived, updatePurchase } from '@/features/purchases/server';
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

/**
 * Stage 1 only: saves a DRAFT receipt against the purchase's only line. No
 * stock moves and no received quantity changes until it is confirmed.
 */
async function receiveDraft(purchaseId: string, quantity: number, options: { unitCost?: string | null } = {}) {
  const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId } });
  return receivePurchase(receiver, {
    purchaseId,
    receivedAt: '',
    note: null,
    lines: [{ purchaseLineId: line.id, quantity, unitCost: options.unitCost ?? '500.00' }],
    idempotencyKey: unique('rcv'),
  });
}

/** Stage 1 + 2: saves a draft receipt and confirms it, so the units land in Available. */
async function receive(purchaseId: string, quantity: number, options: { unitCost?: string | null } = {}) {
  const draft = await receiveDraft(purchaseId, quantity, options);
  await confirmPurchaseReceipt(receiver, { purchaseId, receiptId: draft.receiptId, idempotencyKey: unique('confirm') });
  return draft;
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

describe('receiving — draft stage', () => {
  it('saves a draft receipt with number, date, receiver and costs, but no inventory effect', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const costReceiver = await createUserContext(prisma, { permissions: ['purchases.receive', 'costs.view'], storeIds: [storeId] });
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    const receipt = await receivePurchase(costReceiver, {
      purchaseId: purchase.id,
      receivedAt: '',
      note: 'shipment one',
      lines: [{ purchaseLineId: line.id, quantity: 10, unitCost: '520.00' }],
    });
    expect(receipt.code).toMatch(/^RCV-\d{6}$/);

    // The draft is a saved receiving record: quantities, date, note, receiver.
    const saved = await prisma.purchaseReceipt.findUniqueOrThrow({ where: { id: receipt.receiptId } });
    expect(saved).toMatchObject({ purchaseId: purchase.id, storeId, note: 'shipment one' });
    expect(saved.confirmedAt).toBeNull();
    expect(saved.receivedByName).toBe(costReceiver.name);
    const receiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: receipt.receiptId } });
    expect(receiptLine).toMatchObject({ quantity: 10, isExtraReceived: false });
    // The purchase-order cost wins even when a cost-visible receiver submits another.
    expect(receiptLine.unitCost.toString()).toBe('500');
    expect(receiptLine.lineTotal.toString()).toBe('5000');

    // No ledger effect whatsoever: no movement, no bucket change, no received quantity.
    expect(await prisma.inventoryMovement.count({ where: { receiptLineId: receiptLine.id } })).toBe(0);
    expect(await bucket('AVAILABLE')).toBe(0);
    expect(await bucket('IN_AIR')).toBe(10);
    expect((await prisma.purchaseLine.findFirstOrThrow({ where: { id: line.id } })).receivedQuantity).toBe(0);
    expect((await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true } })).status).toBe('PENDING');
    // Catalogue cost is manual only, and a draft's cost is not received value.
    const stockItem = await prisma.stockItem.findUniqueOrThrow({ where: { id: stockItemId }, select: { currentCost: true } });
    expect(stockItem.currentCost?.toString()).toBe('500');
  });

  it('persists the draft across reads like a navigation/reload would see it', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const draft = await receiveDraft(purchase.id, 4);
    const detail = await getPurchaseDetail(purchase.id, receiver);
    expect(detail.receipts).toHaveLength(1);
    expect(detail.receipts[0]).toMatchObject({ id: draft.receiptId, code: draft.code, confirmedAt: null, deletedAt: null });
    expect(detail.receipts[0]!.lines[0]).toMatchObject({ quantity: 4, isExtraReceived: false });
  });

  it('uses the planned line cost when a receiver without cost visibility submits no cost', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const draft = await receiveDraft(purchase.id, 2);
    const receiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: draft.receiptId } });
    expect(receiptLine.unitCost.toString()).toBe('500');
    expect(receiptLine.lineTotal.toString()).toBe('1000');
  });

  it('lets a purchase-order cost win over any client-submitted cost, and a null one be entered by a cost-visible user', async () => {
    // A purchase line saved with a cost: the browser can never override it.
    const planned = await createPurchase(admin, basePurchase());
    const plannedLine = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: planned.id } });
    const costReceiver = await createUserContext(prisma, { permissions: ['purchases.receive', 'costs.view'], storeIds: [storeId] });
    const plannedDraft = await receivePurchase(costReceiver, {
      purchaseId: planned.id,
      receivedAt: '',
      note: null,
      lines: [{ purchaseLineId: plannedLine.id, quantity: 1, unitCost: '999.99' }],
    });
    expect((await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: plannedDraft.receiptId } })).unitCost.toFixed(2)).toBe('500.00');

    // A line without a purchase-order cost: a cost-visible receiver enters the actual cost.
    const noCost = await createPurchase(admin, basePurchase());
    const noCostLine = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: noCost.id } });
    await editPurchase(admin, {
      purchaseId: noCost.id,
      expectedVersion: (await prisma.purchase.findUniqueOrThrow({ where: { id: noCost.id }, select: { version: true } })).version,
      lines: [{ id: noCostLine.id, stockItemId: noCostLine.stockItemId, quantity: 10, unitCost: null }],
    });
    const entered = await receivePurchase(costReceiver, {
      purchaseId: noCost.id,
      receivedAt: '',
      note: null,
      lines: [{ purchaseLineId: noCostLine.id, quantity: 1, unitCost: '777.50' }],
    });
    expect((await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: entered.receiptId } })).unitCost.toFixed(2)).toBe('777.50');

    // Without cost visibility no submitted cost is ever trusted.
    const hidden = await receivePurchase(receiver, {
      purchaseId: noCost.id,
      receivedAt: '',
      note: null,
      lines: [{ purchaseLineId: noCostLine.id, quantity: 1, unitCost: '1.00' }],
    });
    expect((await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: hidden.receiptId } })).unitCost.toFixed(2)).toBe('0.00');
  });

  it('reserves the remaining receivable quantity, and drafts can never collectively over-receive', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    await receiveDraft(purchase.id, 6);
    // The first draft already reserves 6 of the 10 ordered units.
    await expect(receiveDraft(purchase.id, 5)).rejects.toMatchObject({ code: 'OVER_RECEIPT' });
    await receiveDraft(purchase.id, 4);
    expect(await bucket('AVAILABLE')).toBe(0);
    // The receivable pool is exhausted by the two drafts together.
    await expect(receiveDraft(purchase.id, 1)).rejects.toMatchObject({ code: 'OVER_RECEIPT' });
    expect(await prisma.purchaseReceipt.count({ where: { purchaseId: purchase.id } })).toBe(2);
  });

  it('refuses a receipt above the receivable quantity and keeps extra received out of the order', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    await expect(receiveDraft(purchase.id, 12)).rejects.toMatchObject({ code: 'OVER_RECEIPT' });
    expect(await bucket('AVAILABLE')).toBe(0);

    // Extra received is a separate action with its own quantity (§3.3.2).
    await expect(
      recordExtraReceived(admin, { purchaseId: purchase.id, reason: 'supplier sent more', lines: [{ purchaseLineId: (await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } })).id, quantity: 2 }] }),
    ).rejects.toMatchObject({ code: 'PURCHASE_STILL_PENDING' });
  });

  it('rejects drafting more than ordered even when the line already has confirmed receipts', async () => {
    const purchase = await createPurchase(admin, { ...basePurchase(), lines: [{ stockItemId, quantity: 3, unitCost: '100.00' }] });
    await receive(purchase.id, 2, { unitCost: '100.00' });
    // Only 1 unit remains receivable once the confirmed 2 count.
    await expect(receiveDraft(purchase.id, 2, { unitCost: '100.00' })).rejects.toMatchObject({ code: 'OVER_RECEIPT' });
    await receiveDraft(purchase.id, 1, { unitCost: '100.00' });
  });

  it('always saves the receipt at the store recorded at creation, never another store', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const otherStore = await createStore(prisma);
    const multi = await createUserContext(prisma, {
      permissions: ['purchases.receive'],
      storeIds: [storeId, otherStore.id],
    });
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    const draft = await receivePurchase(multi, {
      purchaseId: purchase.id,
      receivedAt: '',
      note: 'Delivered to the branch',
      lines: [{ purchaseLineId: line.id, quantity: 10, unitCost: '500.00' }],
      idempotencyKey: unique('rcv'),
    });
    const receipt = await prisma.purchaseReceipt.findUniqueOrThrow({ where: { id: draft.receiptId } });
    expect(receipt.storeId).toBe(storeId);
    // The order itself is In air at the purchase store, not business-wide.
    const inAir = await prisma.inventoryMovement.findFirstOrThrow({ where: { stockItemId, movementType: 'PURCHASE_ORDER' } });
    expect(inAir.destinationStoreId).toBe(storeId);
  });
});

describe('receiving — confirmation stage', () => {
  it('confirms a normal receipt: In air → Available, receivedQuantity increments, status recalculates', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const draft = await receiveDraft(purchase.id, 10, { unitCost: '520.00' });
    const result = await confirmPurchaseReceipt(receiver, { purchaseId: purchase.id, receiptId: draft.receiptId, idempotencyKey: unique('confirm') });
    expect(result.code).toBe(draft.code);

    expect(await bucket('AVAILABLE')).toBe(10);
    expect(await bucket('IN_AIR')).toBe(0);
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    expect(line.receivedQuantity).toBe(10);
    expect(pendingOf(line)).toBe(0);
    const updated = await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true } });
    // Every unit arrived: derived status moves past PENDING; COMPLETE is explicit only.
    expect(updated.status).toBe('PARTIALLY_RECEIVED');

    const receipt = await prisma.purchaseReceipt.findUniqueOrThrow({ where: { id: draft.receiptId } });
    expect(receipt.confirmedAt).toBeInstanceOf(Date);
    expect(receipt.confirmedByName).toBe(receiver.name);
    const receiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: draft.receiptId } });
    const movement = await prisma.inventoryMovement.findFirstOrThrow({ where: { receiptLineId: receiptLine.id, movementType: 'PURCHASE_RECEIPT' } });
    expect(movement).toMatchObject({
      referenceNumber: purchase.code,
      purchaseLineId: receiptLine.purchaseLineId,
      receiptLineId: receiptLine.id,
      sourceBucket: 'IN_AIR',
      destinationBucket: 'AVAILABLE',
      quantity: 10,
    });
    // Receipt keeps its saved (purchase-order) cost through confirmation; catalogue cost untouched.
    expect(receiptLine.unitCost.toString()).toBe('500');
    expect((await prisma.stockItem.findUniqueOrThrow({ where: { id: stockItemId }, select: { currentCost: true } })).currentCost?.toString()).toBe('500');
    const audit = await prisma.activityLog.findFirstOrThrow({ where: { action: 'PURCHASE_RECEIPT_CONFIRMED', entityId: purchase.id } });
    expect(audit.actorId).toBe(receiver.id);
  });

  it('supports partial receipts across several drafts and keeps the purchase PARTIALLY_RECEIVED', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    await receive(purchase.id, 4);
    expect((await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true } })).status).toBe('PARTIALLY_RECEIVED');
    expect(await bucket('AVAILABLE')).toBe(4);
    expect(await bucket('IN_AIR')).toBe(6);

    await receive(purchase.id, 6);
    expect(await bucket('AVAILABLE')).toBe(10);
    expect(await bucket('IN_AIR')).toBe(0);
    expect(await prisma.purchaseReceipt.count({ where: { purchaseId: purchase.id } })).toBe(2);
  });

  it('is atomic when movement validation fails: the receipt stays a draft and nothing moves', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const draft = await receiveDraft(purchase.id, 6);
    // Sabotage the In-air balance so confirmation cannot validate.
    await prisma.inventoryBalance.updateMany({ where: { stockItemId, storeId, bucket: 'IN_AIR' }, data: { quantity: 1 } });

    await expect(confirmPurchaseReceipt(receiver, { purchaseId: purchase.id, receiptId: draft.receiptId })).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    const receipt = await prisma.purchaseReceipt.findUniqueOrThrow({ where: { id: draft.receiptId } });
    expect(receipt.confirmedAt).toBeNull();
    expect(receipt.deletedAt).toBeNull();
    expect((await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } })).receivedQuantity).toBe(0);
    expect(await prisma.inventoryMovement.count({ where: { referenceType: 'PURCHASE', referenceId: purchase.id, movementType: 'PURCHASE_RECEIPT' } })).toBe(0);
    expect(await prisma.activityLog.count({ where: { action: 'PURCHASE_RECEIPT_CONFIRMED', entityId: purchase.id } })).toBe(0);
  });

  it('is idempotent: confirming twice never duplicates movements or received quantities', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const draft = await receiveDraft(purchase.id, 4);
    await confirmPurchaseReceipt(receiver, { purchaseId: purchase.id, receiptId: draft.receiptId, idempotencyKey: unique('confirm') });
    const movementCount = await prisma.inventoryMovement.count({ where: { referenceType: 'PURCHASE', referenceId: purchase.id, movementType: 'PURCHASE_RECEIPT' } });

    await expect(confirmPurchaseReceipt(receiver, { purchaseId: purchase.id, receiptId: draft.receiptId, idempotencyKey: unique('confirm-again') }))
      .rejects.toMatchObject({ code: 'RECEIPT_ALREADY_CONFIRMED' });
    expect(await prisma.inventoryMovement.count({ where: { referenceType: 'PURCHASE', referenceId: purchase.id, movementType: 'PURCHASE_RECEIPT' } })).toBe(movementCount);
    expect((await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } })).receivedQuantity).toBe(4);
    expect(await bucket('AVAILABLE')).toBe(4);
  });

  it('refuses to confirm a deleted draft', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const draft = await receiveDraft(purchase.id, 4);
    await deletePurchaseReceipt(receiver, { purchaseId: purchase.id, receiptId: draft.receiptId, reason: 'wrong shipment recorded' });
    await expect(confirmPurchaseReceipt(receiver, { purchaseId: purchase.id, receiptId: draft.receiptId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await prisma.inventoryMovement.count({ where: { referenceType: 'PURCHASE', referenceId: purchase.id, movementType: 'PURCHASE_RECEIPT' } })).toBe(0);
  });

  it('refuses confirmation on a completed or cancelled purchase', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const draft = await receiveDraft(purchase.id, 4);
    // Both closes are impossible with an active draft through the commands; the
    // guard is defense in depth against any state that slipped through.
    await prisma.purchase.update({ where: { id: purchase.id }, data: { status: 'COMPLETE' } });
    await expect(confirmPurchaseReceipt(receiver, { purchaseId: purchase.id, receiptId: draft.receiptId })).rejects.toMatchObject({ code: 'INVALID_STATUS' });
    await prisma.purchase.update({ where: { id: purchase.id }, data: { status: 'CANCELLED' } });
    await expect(confirmPurchaseReceipt(receiver, { purchaseId: purchase.id, receiptId: draft.receiptId })).rejects.toMatchObject({ code: 'INVALID_STATUS' });
    const receipt = await prisma.purchaseReceipt.findUniqueOrThrow({ where: { id: draft.receiptId } });
    expect(receipt.confirmedAt).toBeNull();
    expect(await prisma.inventoryMovement.count({ where: { receiptLine: { receiptId: draft.receiptId } } })).toBe(0);
  });

  it('revalidates every reservation at confirmation time', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const first = await receiveDraft(purchase.id, 6);
    const second = await receiveDraft(purchase.id, 4);
    await confirmPurchaseReceipt(receiver, { purchaseId: purchase.id, receiptId: first.receiptId });
    // The confirmed 6 units now count; the other draft still reserves its 4.
    await expect(editPurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      receiptId: second.receiptId,
      reason: 'try to grow past the order',
      lines: [{ purchaseLineId: (await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } })).id, quantity: 5 }],
    })).rejects.toMatchObject({ code: 'OVER_RECEIPT' });
    await confirmPurchaseReceipt(receiver, { purchaseId: purchase.id, receiptId: second.receiptId });
    expect((await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } })).receivedQuantity).toBe(10);
    // Nothing is receivable any more.
    await expect(receiveDraft(purchase.id, 1)).rejects.toMatchObject({ code: 'OVER_RECEIPT' });
  });
});

describe('draft receipt editing and deletion', () => {
  it('edits a draft\'s quantities, date, note and eligible costs without any inventory effect', async () => {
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
    const receipt = await receiveDraft(purchase.id, 4);
    const firstReceiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: receipt.receiptId, purchaseLineId: firstLine.id } });

    // A line with a purchase-order cost cannot be re-costed, even by a cost-visible user.
    const costReceiver = await createUserContext(prisma, { permissions: ['purchases.receive', 'costs.view'], storeIds: [storeId] });
    await editPurchaseReceipt(costReceiver, {
      purchaseId: purchase.id,
      receiptId: receipt.receiptId,
      reason: 'try to re-cost a planned line',
      lines: [{ purchaseLineId: firstLine.id, quantity: 5, unitCost: '999.00' }],
    });
    expect((await prisma.purchaseReceiptLine.findUniqueOrThrow({ where: { id: firstReceiptLine.id } })).unitCost.toFixed(2)).toBe('500.00');

    await editPurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      receiptId: receipt.receiptId,
      reason: 'Corrected the count',
      receivedAt: '2027-01-02',
      note: 'second delivery',
      lines: [
        { purchaseLineId: firstLine.id, quantity: 5 },
        { purchaseLineId: secondLine.id, quantity: 2 },
      ],
      idempotencyKey: unique('receipt-edit'),
    });
    // Quantities changed on the draft only.
    expect((await prisma.purchaseReceiptLine.findUniqueOrThrow({ where: { id: firstReceiptLine.id } })).quantity).toBe(5);
    const addedReceiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: receipt.receiptId, purchaseLineId: secondLine.id } });
    // The planned cost carries into the added draft item; totals recalculate.
    expect(addedReceiptLine).toMatchObject({ quantity: 2 });
    expect(addedReceiptLine.unitCost.toFixed(2)).toBe('300.00');
    expect(addedReceiptLine.lineTotal.toFixed(2)).toBe('600.00');
    const saved = await prisma.purchaseReceipt.findUniqueOrThrow({ where: { id: receipt.receiptId } });
    expect(saved.note).toBe('second delivery');
    expect(saved.receivedAt.getUTCFullYear()).toBe(2027);
    // No inventory effect at all: no movement, no bucket change, no received quantity.
    expect(await prisma.inventoryMovement.count({ where: { receiptLine: { receipt: { purchaseId: purchase.id } } } })).toBe(0);
    // bucket() reads the first product's item; the second line is another item.
    expect(await bucket('AVAILABLE')).toBe(0);
    expect(await bucket('IN_AIR')).toBe(10);
    expect((await prisma.purchaseLine.findFirstOrThrow({ where: { id: firstLine.id } })).receivedQuantity).toBe(0);
    expect((await prisma.purchaseLine.findFirstOrThrow({ where: { id: secondLine.id } })).receivedQuantity).toBe(0);
    expect((await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true } })).status).toBe('PENDING');
    const audit = await prisma.activityLog.findFirstOrThrow({
      where: { action: 'PURCHASE_RECEIPT_DRAFT_EDITED', entityId: receipt.receiptId },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).toMatchObject({ actorId: receiver.id, reason: 'Corrected the count' });
    expect(audit.afterData).toBeTruthy();
  });

  it('soft-deletes removed draft items, keeps them as audit history, and restores them on request', async () => {
    const secondItem = await makeProduct(unique('Removable draft item'), '300.00');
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
    const draft = await receiveDraft(purchase.id, 4);
    await editPurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      receiptId: draft.receiptId,
      reason: 'add the second variant',
      lines: [
        { purchaseLineId: firstLine.id, quantity: 4 },
        { purchaseLineId: secondLine.id, quantity: 2 },
      ],
      idempotencyKey: unique('receipt-edit'),
    });
    const secondReceiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: draft.receiptId, purchaseLineId: secondLine.id } });

    // Omitting an item from the edit removes it from the draft with an audit trail.
    await editPurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      receiptId: draft.receiptId,
      reason: 'Removed duplicate variant count',
      lines: [{ purchaseLineId: firstLine.id, quantity: 4 }],
      idempotencyKey: unique('receipt-edit'),
    });
    const removed = await prisma.purchaseReceiptLine.findUniqueOrThrow({ where: { id: secondReceiptLine.id } });
    expect(removed).toMatchObject({
      quantity: 2,
      deletedById: receiver.id,
      deleteReason: 'Removed duplicate variant count',
    });
    expect(removed.deletedAt).toBeInstanceOf(Date);
    expect(await prisma.inventoryMovement.count({ where: { receiptLine: { receipt: { purchaseId: purchase.id } } } })).toBe(0);

    // The next edit brings the item back as an active draft item.
    await editPurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      receiptId: draft.receiptId,
      reason: 'Restored removed draft item',
      lines: [
        { purchaseLineId: firstLine.id, quantity: 4 },
        { purchaseLineId: secondLine.id, quantity: 1 },
      ],
      idempotencyKey: unique('receipt-edit'),
    });
    const restored = await prisma.purchaseReceiptLine.findUniqueOrThrow({ where: { id: secondReceiptLine.id } });
    expect(restored).toMatchObject({ quantity: 1, deletedAt: null });
    expect(restored.unitCost.toFixed(2)).toBe('300.00');
  });

  it('deletes a draft without reversing anything and releases its reservation', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const draft = await receiveDraft(purchase.id, 4);
    const receiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: draft.receiptId } });

    const result = await deletePurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      receiptId: draft.receiptId,
      reason: 'Duplicate entry was recorded',
      idempotencyKey: unique('receipt-delete'),
    });
    expect(result).toEqual({ alreadyDeleted: false });
    // A draft never moved stock, so the buckets are untouched and nothing reversed.
    expect(await bucket('AVAILABLE')).toBe(0);
    expect(await bucket('IN_AIR')).toBe(10);
    expect((await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } })).receivedQuantity).toBe(0);
    expect((await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true } })).status).toBe('PENDING');
    expect(await prisma.inventoryMovement.count({ where: { referenceType: 'PURCHASE', referenceId: purchase.id, movementType: 'REVERSAL' } })).toBe(0);

    // The receipt and its lines stay as audit history.
    const savedReceipt = await prisma.purchaseReceipt.findUniqueOrThrow({ where: { id: draft.receiptId } });
    expect(savedReceipt).toMatchObject({ deletedById: receiver.id, deleteReason: 'Duplicate entry was recorded' });
    expect(savedReceipt.deletedAt).toBeInstanceOf(Date);
    expect(await prisma.purchaseReceiptLine.count({ where: { id: receiptLine.id } })).toBe(1);
    const activity = await prisma.activityLog.findFirstOrThrow({ where: { action: 'PURCHASE_RECEIPT_DRAFT_DELETED', entityId: draft.receiptId } });
    expect(activity).toMatchObject({ actorId: receiver.id, reason: 'Duplicate entry was recorded' });

    // Deleting the draft released its reservation for a fresh draft.
    await receiveDraft(purchase.id, 4);
    expect(await prisma.purchaseReceipt.count({ where: { purchaseId: purchase.id, deletedAt: null } })).toBe(1);
  });

  it('a confirmed receipt cannot be edited, deleted or demoted — through any path', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const draft = await receiveDraft(purchase.id, 4);
    await confirmPurchaseReceipt(receiver, { purchaseId: purchase.id, receiptId: draft.receiptId });

    await expect(editPurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      receiptId: draft.receiptId,
      reason: 'stale browser retry',
      lines: [{ purchaseLineId: (await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } })).id, quantity: 9 }],
    })).rejects.toMatchObject({ code: 'RECEIPT_CONFIRMED_IMMUTABLE' });
    await expect(deletePurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      receiptId: draft.receiptId,
      reason: 'stale browser retry',
    })).rejects.toMatchObject({ code: 'RECEIPT_CONFIRMED_IMMUTABLE' });

    // Nothing changed: quantities, buckets and the receipt itself.
    expect((await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } })).receivedQuantity).toBe(4);
    expect(await bucket('AVAILABLE')).toBe(4);
    const receipt = await prisma.purchaseReceipt.findUniqueOrThrow({ where: { id: draft.receiptId } });
    expect(receipt.confirmedAt).toBeInstanceOf(Date);
    expect(receipt.deletedAt).toBeNull();
  });

  it('enforces receipt permissions and rejects edits on closed purchases', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const draft = await receiveDraft(purchase.id, 4);
    const viewer = await createUserContext(prisma, { permissions: ['purchases.view'], storeIds: [storeId] });
    await expect(deletePurchaseReceipt(viewer, {
      purchaseId: purchase.id,
      receiptId: draft.receiptId,
      reason: 'Unauthorized receipt removal',
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // Completion is refused while the draft exists; confirm, then close.
    await expect(completePurchase(admin, { purchaseId: purchase.id, reason: 'close before edit', idempotencyKey: unique('complete') }))
      .rejects.toMatchObject({ code: 'PURCHASE_HAS_DRAFT_RECEIPTS' });
    await confirmPurchaseReceipt(receiver, { purchaseId: purchase.id, receiptId: draft.receiptId });
    await completePurchase(admin, { purchaseId: purchase.id, reason: 'close before edit', idempotencyKey: unique('complete') });
    await expect(editPurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      receiptId: draft.receiptId,
      reason: 'Late correction request',
      lines: [{ purchaseLineId: (await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } })).id, quantity: 3 }],
    })).rejects.toMatchObject({ code: 'INVALID_STATUS' });
    await expect(deletePurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      receiptId: draft.receiptId,
      reason: 'Late removal request',
    })).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  });
});

describe('extra received (§3.3.2) — two-stage lifecycle', () => {
  async function purchaseLineId(purchaseId: string): Promise<string> {
    return (await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId } })).id;
  }

  it('saves a surplus as a draft; confirmation moves Null → Available and increments the aggregate', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    await receive(purchase.id, 10);
    const lineId = await purchaseLineId(purchase.id);

    const result = await recordExtraReceived(admin, {
      purchaseId: purchase.id,
      reason: 'Supplier shipped a spare carton',
      lines: [{ purchaseLineId: lineId, quantity: 2 }],
    });
    expect(result.total).toBe(2);
    expect(result.draftReceiptCode).toBeTruthy();

    // Draft stage: the surplus is only reserved intent — no movement, no aggregate.
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { id: lineId } });
    expect(line.receivedQuantity).toBe(10);
    expect(pendingOf(line)).toBe(0);
    expect(line.extraReceivedQuantity).toBe(0);
    expect(await bucket('AVAILABLE')).toBe(10);
    const draftReceiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { purchaseLineId: lineId, isExtraReceived: true } });
    expect(draftReceiptLine.quantity).toBe(2);
    expect((await prisma.purchaseReceipt.findUniqueOrThrow({ where: { id: draftReceiptLine.receiptId } })).confirmedAt).toBeNull();
    expect(await prisma.inventoryMovement.count({ where: { receiptLineId: draftReceiptLine.id } })).toBe(0);

    // Confirm: Null → Available, and only now the extra-received aggregate moves.
    await confirmPurchaseReceipt(admin, { purchaseId: purchase.id, receiptId: draftReceiptLine.receiptId, idempotencyKey: unique('confirm-extra') });
    expect((await prisma.purchaseLine.findFirstOrThrow({ where: { id: lineId } })).extraReceivedQuantity).toBe(2);
    expect(await bucket('AVAILABLE')).toBe(12);
    const movement = await prisma.inventoryMovement.findFirstOrThrow({ where: { receiptLineId: draftReceiptLine.id, sourceBucket: 'NULL', destinationBucket: 'AVAILABLE' } });
    expect(movement.quantity).toBe(2);
    expect(movement.purchaseLineId).toBe(draftReceiptLine.purchaseLineId);
    expect(movement.referenceType).toBe('PURCHASE');
    expect((await prisma.purchaseReceipt.findUniqueOrThrow({ where: { id: draftReceiptLine.receiptId } })).confirmedAt).toBeInstanceOf(Date);
  });

  it('adjusts confirmed extra received append-only, never mutating the confirmed receipt', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    await receive(purchase.id, 10);
    const lineId = await purchaseLineId(purchase.id);
    const extra = await recordExtraReceived(admin, { purchaseId: purchase.id, reason: 'surplus arrived', lines: [{ purchaseLineId: lineId, quantity: 3 }] });
    const extraReceiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { purchaseLineId: lineId, isExtraReceived: true } });
    await confirmPurchaseReceipt(admin, { purchaseId: purchase.id, receiptId: extraReceiptLine.receiptId });
    expect(await bucket('AVAILABLE')).toBe(13);

    const confirmedQuantity = extraReceiptLine.quantity;
    await recordExtraReceived(admin, { purchaseId: purchase.id, reason: 'counted only one spare', lines: [{ purchaseLineId: lineId, quantity: -2 }] });
    expect(await bucket('AVAILABLE')).toBe(11);
    expect((await prisma.purchaseLine.findFirstOrThrow({ where: { id: lineId } })).extraReceivedQuantity).toBe(1);

    // Append-only: a reversal movement is linked to the confirmed receipt's movement…
    const originalExtraMovement = await prisma.inventoryMovement.findFirstOrThrow({ where: { receiptLineId: extraReceiptLine.id, reversesMovementId: null } });
    const extraReversal = await prisma.inventoryMovement.findFirstOrThrow({ where: { reversesMovementId: originalExtraMovement.id } });
    expect(extraReversal).toMatchObject({
      quantity: 2,
      purchaseLineId: extraReceiptLine.purchaseLineId,
      receiptLineId: extraReceiptLine.id,
      sourceBucket: 'AVAILABLE',
      destinationBucket: 'NULL',
    });
    // …while the confirmed receipt and its line stay exactly as confirmed.
    const lineAfter = await prisma.purchaseReceiptLine.findUniqueOrThrow({ where: { id: extraReceiptLine.id } });
    expect(lineAfter.quantity).toBe(confirmedQuantity);
    expect(lineAfter.deletedAt).toBeNull();
    expect((await prisma.purchaseReceipt.findUniqueOrThrow({ where: { id: extraReceiptLine.receiptId } })).confirmedAt).toBeInstanceOf(Date);

    /*
     * Once the spare sold, Available no longer holds it. Reducing extra received
     * would have to dip Available below zero, which no source bucket may do (§6).
     */
    await prisma.inventoryBalance.updateMany({ where: { stockItemId, storeId, bucket: 'AVAILABLE' }, data: { quantity: 0 } });
    await expect(
      recordExtraReceived(admin, { purchaseId: purchase.id, reason: 'correcting the surplus', lines: [{ purchaseLineId: lineId, quantity: -1 }] }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    expect((await prisma.purchaseLine.findFirstOrThrow({ where: { id: lineId } })).extraReceivedQuantity).toBe(1);
    expect(extra.total).toBe(3);
  });

  it('an extra draft after Complete can be saved and deleted but never confirmed', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    await receive(purchase.id, 10);
    await completePurchase(admin, { purchaseId: purchase.id, reason: 'closing', idempotencyKey: unique('complete') });
    const lineId = await purchaseLineId(purchase.id);
    const result = await recordExtraReceived(admin, { purchaseId: purchase.id, reason: 'late spare', lines: [{ purchaseLineId: lineId, quantity: 1 }] });
    expect(result.draftReceiptCode).toBeTruthy();
    // The draft is saved but its confirmation is refused on a completed purchase.
    const draftLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { purchaseLineId: lineId, isExtraReceived: true } });
    await expect(confirmPurchaseReceipt(admin, { purchaseId: purchase.id, receiptId: draftLine.receiptId })).rejects.toMatchObject({ code: 'INVALID_STATUS' });
    expect(await bucket('AVAILABLE')).toBe(10);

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

    await cancelPurchase(admin, { purchaseId: purchase.id, reason: 'supplier cancelled the edited order', idempotencyKey: unique('cancel') });

    expect(await bucket('AVAILABLE')).toBe(0);
    expect(await bucket('IN_AIR')).toBe(0);
    expect(await bucket('LOST_IN_AIR')).toBe(0);
    expect((await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true } })).status).toBe('CANCELLED');
  });

  it('a purchase with a confirmed receipt cannot be cancelled', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const draft = await receiveDraft(purchase.id, 4);
    await confirmPurchaseReceipt(receiver, { purchaseId: purchase.id, receiptId: draft.receiptId });
    await expect(
      cancelPurchase(admin, { purchaseId: purchase.id, reason: 'supplier pulled out', idempotencyKey: unique('cancel') }),
    ).rejects.toMatchObject({ code: 'PURCHASE_HAS_RECEIPT_HISTORY' });
    expect((await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true } })).status).toBe('PARTIALLY_RECEIVED');
    expect(await bucket('AVAILABLE')).toBe(4);
    expect(await bucket('IN_AIR')).toBe(6);
  });

  it('a purchase with an active draft receipt cannot be cancelled', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    await receiveDraft(purchase.id, 4);
    await expect(
      cancelPurchase(admin, { purchaseId: purchase.id, reason: 'supplier pulled out', idempotencyKey: unique('cancel') }),
    ).rejects.toMatchObject({ code: 'PURCHASE_HAS_RECEIPT_HISTORY' });
    expect((await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true } })).status).toBe('PENDING');
    expect(await bucket('IN_AIR')).toBe(10);
  });

  it('a purchase with a soft-deleted draft receipt cannot be cancelled either', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const draft = await receiveDraft(purchase.id, 4);
    await deletePurchaseReceipt(receiver, { purchaseId: purchase.id, receiptId: draft.receiptId, reason: 'duplicate draft removed' });
    await expect(
      cancelPurchase(admin, { purchaseId: purchase.id, reason: 'supplier pulled out', idempotencyKey: unique('cancel') }),
    ).rejects.toMatchObject({ code: 'PURCHASE_HAS_RECEIPT_HISTORY' });
    expect((await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true } })).status).toBe('PENDING');
  });

  it('a purchase with legacy received quantities but no receipt rows cannot be cancelled', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    await prisma.purchaseLine.update({ where: { id: line.id }, data: { receivedQuantity: 4 } });
    await expect(
      cancelPurchase(admin, { purchaseId: purchase.id, reason: 'supplier pulled out', idempotencyKey: unique('cancel') }),
    ).rejects.toMatchObject({ code: 'PURCHASE_HAS_RECEIPT_HISTORY' });
    // Extra-received quantities count as history too.
    const second = await createPurchase(admin, basePurchase());
    const secondLine = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: second.id } });
    await prisma.purchaseLine.update({ where: { id: secondLine.id }, data: { extraReceivedQuantity: 2 } });
    await expect(
      cancelPurchase(admin, { purchaseId: second.id, reason: 'supplier pulled out', idempotencyKey: unique('cancel') }),
    ).rejects.toMatchObject({ code: 'PURCHASE_HAS_RECEIPT_HISTORY' });
  });

  it('a refused cancellation changes nothing at all', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const draft = await receiveDraft(purchase.id, 4);
    const movementsBefore = await prisma.inventoryMovement.count({ where: { referenceType: 'PURCHASE', referenceId: purchase.id } });
    const lineBefore = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });

    await expect(
      cancelPurchase(admin, { purchaseId: purchase.id, reason: 'supplier pulled out', idempotencyKey: unique('cancel') }),
    ).rejects.toMatchObject({ code: 'PURCHASE_HAS_RECEIPT_HISTORY' });

    const row = await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true, cancelledAt: true, cancelReason: true } });
    expect(row.status).toBe('PENDING');
    expect(row.cancelledAt).toBeNull();
    expect(row.cancelReason).toBeNull();
    expect(await prisma.inventoryMovement.count({ where: { referenceType: 'PURCHASE', referenceId: purchase.id } })).toBe(movementsBefore);
    expect((await prisma.purchaseLine.findFirstOrThrow({ where: { id: lineBefore.id } })).receivedQuantity).toBe(lineBefore.receivedQuantity);
    expect((await prisma.purchaseReceipt.findUniqueOrThrow({ where: { id: draft.receiptId } })).deletedAt).toBeNull();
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

  it('draft receipts protect ordered quantities and block line removal', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const lineId = (await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } })).id;
    await receiveDraft(purchase.id, 4);

    // Protected quantity = received + lost + draft-reserved (4): 3 is too low.
    await expect(
      editPurchase(receiver, {
        purchaseId: purchase.id,
        expectedVersion: await versionOf(purchase.id),
        lines: [{ id: lineId, stockItemId, quantity: 3, unitCost: '500.00' }],
      }),
    ).rejects.toMatchObject({ code: 'ORDERED_BELOW_HISTORY' });
    // Reducing exactly to the protected quantity stays legal.
    await editPurchase(receiver, {
      purchaseId: purchase.id,
      expectedVersion: await versionOf(purchase.id),
      lines: [{ id: lineId, stockItemId, quantity: 4, unitCost: '500.00' }],
    });
    expect((await prisma.purchaseLine.findFirstOrThrow({ where: { id: lineId } })).orderedQuantity).toBe(4);
    // Quantities above the reservation stay editable.
    await editPurchase(receiver, {
      purchaseId: purchase.id,
      expectedVersion: await versionOf(purchase.id),
      lines: [{ id: lineId, stockItemId, quantity: 8, unitCost: '500.00' }],
    });
    expect((await prisma.purchaseLine.findFirstOrThrow({ where: { id: lineId } })).orderedQuantity).toBe(8);

    // A line referenced by an active draft receipt cannot be removed.
    await expect(
      editPurchase(receiver, {
        purchaseId: purchase.id,
        expectedVersion: await versionOf(purchase.id),
        lines: [],
      }),
    ).rejects.toMatchObject({ code: 'LINE_HAS_DRAFT_RECEIPT' });
    // Deleting the draft releases the line for removal again.
    const draft = await prisma.purchaseReceipt.findFirstOrThrow({ where: { purchaseId: purchase.id, deletedAt: null } });
    await deletePurchaseReceipt(receiver, { purchaseId: purchase.id, receiptId: draft.id, reason: 'released for a line edit' });
    await editPurchase(receiver, {
      purchaseId: purchase.id,
      expectedVersion: await versionOf(purchase.id),
      lines: [],
    });
    expect((await prisma.purchaseLine.findFirstOrThrow({ where: { id: lineId } })).orderedQuantity).toBe(0);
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

describe('receipt correction (§3.5) — append-only adjustments', () => {
  it('moves units back Available → In air without mutating the confirmed receipt', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const draft = await receiveDraft(purchase.id, 6);
    await confirmPurchaseReceipt(receiver, { purchaseId: purchase.id, receiptId: draft.receiptId });
    const lineId = (await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } })).id;
    const receiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: draft.receiptId } });

    const result = await correctPurchaseReceipt(receiver, {
      purchaseId: purchase.id,
      reason: 'Two pairs went back to the supplier',
      lines: [{ receiptLineId: receiptLine.id, quantity: 2 }],
    });
    expect(result.total).toBe(2);
    expect(await bucket('AVAILABLE')).toBe(4);
    expect(await bucket('IN_AIR')).toBe(6);

    // The confirmed aggregate decrements; the receipt line is untouched.
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { id: lineId } });
    expect(line.receivedQuantity).toBe(4);
    expect(pendingOf(line)).toBe(6);
    const unchangedLine = await prisma.purchaseReceiptLine.findUniqueOrThrow({ where: { id: receiptLine.id } });
    expect(unchangedLine.quantity).toBe(6);
    expect(unchangedLine.deletedAt).toBeNull();
    expect((await prisma.purchaseReceipt.findUniqueOrThrow({ where: { id: draft.receiptId } })).confirmedAt).toBeInstanceOf(Date);

    // The adjustment is an append-only ledger reversal linked to the original movement.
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

  it('allows partial adjustments while preserving the original movement and receipt line', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const draft = await receiveDraft(purchase.id, 5);
    await confirmPurchaseReceipt(receiver, { purchaseId: purchase.id, receiptId: draft.receiptId });
    const receiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: draft.receiptId } });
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
    // The receipt line keeps its confirmed quantity; only the ledger and the
    // confirmed aggregate moved.
    expect((await prisma.purchaseReceiptLine.findUniqueOrThrow({ where: { id: receiptLine.id } })).quantity).toBe(5);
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

  it('refuses to adjust a draft receipt — drafts are edited, not corrected', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const draft = await receiveDraft(purchase.id, 4);
    const receiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: draft.receiptId } });
    await expect(
      correctPurchaseReceipt(receiver, { purchaseId: purchase.id, reason: 'drafts have nothing to reverse', lines: [{ receiptLineId: receiptLine.id, quantity: 1 }] }),
    ).rejects.toMatchObject({ code: 'RECEIPT_NOT_CONFIRMED' });
    expect(await prisma.inventoryMovement.count({ where: { receiptLineId: receiptLine.id } })).toBe(0);
  });

  it('refuses to correct more than was received and needs Available to cover it', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const draft = await receiveDraft(purchase.id, 4);
    await confirmPurchaseReceipt(receiver, { purchaseId: purchase.id, receiptId: draft.receiptId });
    const receiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: draft.receiptId } });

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
    const draft = await receiveDraft(purchase.id, 4);
    await confirmPurchaseReceipt(receiver, { purchaseId: purchase.id, receiptId: draft.receiptId });
    await completePurchase(admin, { purchaseId: purchase.id, reason: 'closing', idempotencyKey: unique('complete') });
    const receiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: draft.receiptId } });
    await expect(
      correctPurchaseReceipt(receiver, { purchaseId: purchase.id, reason: 'too late', lines: [{ receiptLineId: receiptLine.id, quantity: 1 }] }),
    ).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  });
});

describe('completing a purchase', () => {
  it('refuses to complete while draft receipts await confirmation', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    await receiveDraft(purchase.id, 4);
    await expect(
      completePurchase(admin, { purchaseId: purchase.id, reason: 'Vendor closed shop', idempotencyKey: unique('complete') }),
    ).rejects.toMatchObject({ code: 'PURCHASE_HAS_DRAFT_RECEIPTS' });
    // Nothing happened: no write-off, no status change.
    expect((await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true } })).status).toBe('PENDING');
    expect(await bucket('LOST_IN_AIR')).toBe(0);
    expect((await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } })).lostQuantity).toBe(0);
  });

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
    await expect(receiveDraft(purchase.id, 1)).rejects.toMatchObject({ code: 'INVALID_STATUS' });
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
    const variantDraft = await receivePurchase(receiver, {
      purchaseId: purchase.id,
      receivedAt: '',
      note: null,
      lines: [{ purchaseLineId: line.id, quantity: 5, unitCost: '880.00' }],
      idempotencyKey: unique('rcv'),
    });
    await confirmPurchaseReceipt(receiver, { purchaseId: purchase.id, receiptId: variantDraft.receiptId, idempotencyKey: unique('confirm') });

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
