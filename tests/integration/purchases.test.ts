import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/service';
import { completePurchase, createPurchase, getPurchaseDetail, listPurchases, pendingOf, receivePurchase, updatePurchase } from '@/features/purchases/service';
import { attributeImageMap, resolveStockItemImage } from '@/features/catalogue/image-inheritance';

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
  admin = await createUserContext(prisma, { isAdministrator: true });
  const store = await createStore(prisma);
  storeId = store.id;
  receiver = await createUserContext(prisma, {
    permissions: ['purchases.view', 'purchases.create', 'purchases.receive', 'purchases.complete'],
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

/** Receives a quantity against the purchase's only line. */
async function receive(purchaseId: string, quantity: number, options: { unitCost?: string | null; receiveOver?: boolean; overReceiptReason?: string | null; store?: string } = {}) {
  const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId } });
  return receivePurchase(options.receiveOver ?? false, options.receiveOver ? admin : receiver, {
    purchaseId,
    storeId: options.store ?? storeId,
    receivedAt: '',
    note: null,
    lines: [{ purchaseLineId: line.id, quantity, unitCost: options.unitCost ?? '500.00' }],
    overReceiptReason: options.overReceiptReason ?? null,
    idempotencyKey: unique('rcv'),
  });
}

/** Reads one bucket for the fixture item in the receiving store. */
async function bucket(name: 'ON_HAND' | 'IN_AIR' | 'LOST_IN_AIR' | 'COMPLETE', store: string | null = storeId) {
  const row = await prisma.inventoryBalance.findFirst({
    where: { stockItemId, bucket: name, storeId: name === 'IN_AIR' || name === 'LOST_IN_AIR' ? null : store },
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
    // Ordered units leave Null and wait in the business-wide In air bucket.
    expect(await bucket('IN_AIR', null)).toBe(10);
    expect(await bucket('ON_HAND')).toBe(0);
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

    // A typed cost is recorded on the document and never rewrites the variant.
    await createPurchase(admin, { ...basePurchase(), lines: [{ stockItemId, quantity: 1, unitCost: '999.00' }] });
    const variant = await prisma.productVariant.findFirstOrThrow({ where: { stockItem: { id: stockItemId } }, select: { cost: true } });
    expect(variant.cost?.toFixed(2)).toBe('500.00');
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
  it('receives stock from In air to On hand and records the receipt cost without touching catalogue cost', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const receipt = await receive(purchase.id, 10, { unitCost: '520.00' });
    expect(receipt.code).toMatch(/^RCV-\d{6}$/);
    expect(receipt.overReceived).toBe(false);

    expect(await bucket('ON_HAND')).toBe(10);
    expect(await bucket('IN_AIR', null)).toBe(0);
    const updated = await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true } });
    expect(updated.status).toBe('COMPLETE');

    const receiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: receipt.receiptId } });
    expect(receiptLine.unitCost.toString()).toBe('520');
    expect(receiptLine.lineTotal.toString()).toBe('5200');
    // Catalogue cost is manual only.
    const variant = await prisma.productVariant.findFirstOrThrow({ where: { stockItem: { id: stockItemId } }, select: { cost: true } });
    expect(variant.cost?.toString()).toBe('500');

    const movement = await prisma.inventoryMovement.findFirstOrThrow({ where: { stockItemId, movementType: 'PURCHASE_RECEIPT' } });
    expect(movement.referenceNumber).toBe(purchase.code);
    expect(movement.sourceBucket).toBe('IN_AIR');
    expect(movement.destinationBucket).toBe('ON_HAND');
  });

  it('supports partial receipts and keeps the purchase PARTIALLY_RECEIVED', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    await receive(purchase.id, 4);
    expect((await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true } })).status).toBe('PARTIALLY_RECEIVED');
    expect(await bucket('ON_HAND')).toBe(4);
    expect(await bucket('IN_AIR', null)).toBe(6);

    await receive(purchase.id, 6);
    expect((await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true } })).status).toBe('COMPLETE');
    expect(await bucket('ON_HAND')).toBe(10);
    expect(await prisma.purchaseReceipt.count({ where: { purchaseId: purchase.id } })).toBe(2);
  });

  it('receives at any store, not only the one recorded at creation', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const otherStore = await createStore(prisma);
    const multi = await createUserContext(prisma, {
      permissions: ['purchases.receive'],
      storeIds: [storeId, otherStore.id],
    });
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    const receipt = await receivePurchase(false, multi, {
      purchaseId: purchase.id,
      storeId: otherStore.id,
      receivedAt: '',
      note: 'Delivered to the branch',
      lines: [{ purchaseLineId: line.id, quantity: 10, unitCost: '500.00' }],
      overReceiptReason: null,
      idempotencyKey: unique('rcv'),
    });
    expect(receipt.overReceived).toBe(false);
    const balance = await prisma.inventoryBalance.findFirstOrThrow({
      where: { stockItemId, storeId: otherStore.id, bucket: 'ON_HAND' },
      select: { quantity: true },
    });
    expect(balance.quantity).toBe(10);
  });

  it('blocks over-receipt without permission and requires a reason with it', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    await expect(receive(purchase.id, 12, { overReceiptReason: 'supplier sent extra' })).rejects.toThrow(/receive_over/);
    await expect(
      receive(purchase.id, 12, { receiveOver: true, overReceiptReason: null }),
    ).rejects.toThrow(/reason is required/i);

    const receipt = await receive(purchase.id, 12, { receiveOver: true, overReceiptReason: 'Supplier shipped two extra pairs' });
    expect(receipt.overReceived).toBe(true);
    // The extra units never existed In air, so they come in from Null instead.
    expect(await bucket('ON_HAND')).toBe(12);
    expect(await bucket('IN_AIR', null)).toBe(0);
    const over = await prisma.inventoryMovement.findFirstOrThrow({ where: { stockItemId, sourceBucket: 'NULL', destinationBucket: 'ON_HAND' } });
    expect(over.quantity).toBe(2);
    expect(over.reason).toContain('extra');
    const activity = await prisma.activityLog.findFirstOrThrow({ where: { action: 'PURCHASE_RECEIVED_OVER' } });
    expect(activity.reason).toContain('extra');
  });

  it('rejects receiving more than ordered even when the line already has receipts', async () => {
    const purchase = await createPurchase(admin, { ...basePurchase(), lines: [{ stockItemId, quantity: 3, unitCost: '100.00' }] });
    await receive(purchase.id, 2, { unitCost: '100.00' });
    await expect(receive(purchase.id, 2, { unitCost: '100.00' })).rejects.toThrow(/exceed/i);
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
    expect(await bucket('LOST_IN_AIR', null)).toBe(6);
    expect(await bucket('IN_AIR', null)).toBe(0);
    expect(await bucket('ON_HAND')).toBe(4);
    const row = await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true, completedByName: true } });
    expect(row.status).toBe('COMPLETE');
    expect(row.completedByName).toBe(admin.name);

    // A second completion is a harmless no-op.
    const again = await completePurchase(admin, { purchaseId: purchase.id, reason: 'again', idempotencyKey: unique('complete') });
    expect(again).toMatchObject({ lost: 0, alreadyComplete: true });
    expect(await bucket('LOST_IN_AIR', null)).toBe(6);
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
    await receivePurchase(false, receiver, {
      purchaseId: purchase.id,
      storeId,
      receivedAt: '',
      note: null,
      lines: [{ purchaseLineId: line.id, quantity: 5, unitCost: '880.00' }],
      overReceiptReason: null,
      idempotencyKey: unique('rcv'),
    });

    const balances = await prisma.inventoryBalance.findMany({ where: { storeId, bucket: 'ON_HAND' }, select: { stockItemId: true, quantity: true } });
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
