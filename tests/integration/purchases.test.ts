import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/service';
import { cancelPurchase, createPurchase, getPurchaseDetail, receivePurchase, updatePurchase } from '@/features/purchases/service';
import { attributeImageMap, resolveStockItemImage } from '@/features/catalogue/image-inheritance';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let receiver: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;

async function makeProduct(title: string): Promise<string> {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title,
    baseSku: unique('PUR').toUpperCase(),
    productType: 'REGULAR',
    categoryId: category.id,
    brandId: null,
    description: null,
    sellingPrice: '800.00',
    discountPrice: null,
    purchaseCost: '500.00',
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [],
    variants: [],
  });
  const item = await prisma.stockItem.findFirstOrThrow({ where: { productId: id } });
  return item.id;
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
    permissions: ['purchases.view', 'purchases.create', 'purchases.receive', 'purchases.cancel'],
    storeIds: [storeId],
  });
  stockItemId = await makeProduct(unique('Purchased item'));
});

const basePurchase = () => ({
  storeId,
  purchaseDate: '',
  supplierName: 'Acme Supply',
  supplierContactPerson: null,
  supplierPhone: null,
  supplierEmail: null,
  supplierAddress: null,
  supplierInvoiceNo: 'INV-1',
  declaredTotal: '10000.00',
  extraCharge: '250.00',
  note: null,
  lines: [{ stockItemId, quantity: 10, plannedUnitCost: '500.00' }],
});

describe('average cost', () => {
  it('weights the average cost across two receipts (policy BP-19)', async () => {
    const first = await createPurchase(admin, basePurchase());
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: first.id } });

    // Batch one: 4 units at 100 each.
    await receivePurchase(false, admin, {
      purchaseId: first.id,
      receivedAt: '',
      note: null,
      overReceiptReason: null,
      lines: [{ purchaseLineId: line.id, quantity: 4, actualUnitCost: '100.00' }],
      idempotencyKey: unique('rcv'),
    });
    let stock = await prisma.stockItem.findUniqueOrThrow({ where: { id: line.stockItemId } });
    expect(stock.averageCost?.toFixed(2)).toBe('100.00');

    // Batch two: 6 units at 200 each -> (400 + 1200) / 10 = 160.
    const second = await createPurchase(admin, basePurchase());
    const secondLine = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: second.id } });
    await receivePurchase(false, admin, {
      purchaseId: second.id,
      receivedAt: '',
      note: null,
      overReceiptReason: null,
      lines: [{ purchaseLineId: secondLine.id, quantity: 6, actualUnitCost: '200.00' }],
      idempotencyKey: unique('rcv'),
    });
    stock = await prisma.stockItem.findUniqueOrThrow({ where: { id: line.stockItemId } });
    expect(stock.averageCost?.toFixed(2)).toBe('160.00');
  });
});

describe('updatePurchase', () => {
  it('edits the header of a pending purchase and bumps the version', async () => {
    const { id } = await createPurchase(admin, basePurchase());
    const before = await prisma.purchase.findUniqueOrThrow({ where: { id } });
    await updatePurchase(admin, {
      purchaseId: id,
      expectedVersion: before.version,
      purchaseDate: before.purchaseDate.toISOString().slice(0, 10),
      supplierId: null,
      supplierName: 'Renamed Supplier',
      supplierContactPerson: null,
      supplierPhone: null,
      supplierEmail: null,
      supplierAddress: null,
      supplierInvoiceNo: 'INV-NEW',
      declaredTotal: null,
      extraCharge: null,
      note: null,
    });
    const after = await prisma.purchase.findUniqueOrThrow({ where: { id } });
    expect(after.supplierName).toBe('Renamed Supplier');
    expect(after.supplierInvoiceNo).toBe('INV-NEW');
    expect(after.version).toBe(before.version + 1);
  });

  it('preserves header totals when a user without costs.view edits other fields', async () => {
    const { id } = await createPurchase(admin, {
      ...basePurchase(),
      declaredTotal: '10000.00',
      extraCharge: '250.00',
    });
    const before = await prisma.purchase.findUniqueOrThrow({ where: { id } });
    await updatePurchase(receiver, {
      purchaseId: id,
      expectedVersion: before.version,
      purchaseDate: before.purchaseDate.toISOString().slice(0, 10),
      supplierId: null,
      supplierName: 'Supplier updated without cost access',
      supplierContactPerson: null,
      supplierPhone: null,
      supplierEmail: null,
      supplierAddress: null,
      supplierInvoiceNo: null,
      declaredTotal: null,
      extraCharge: null,
      note: null,
    });
    const after = await prisma.purchase.findUniqueOrThrow({ where: { id } });
    expect(after.declaredTotal?.toFixed(2)).toBe('10000.00');
    expect(after.extraCharge?.toFixed(2)).toBe('250.00');
  });

  it('clears optional supplier fields when they are emptied', async () => {
    const { id } = await createPurchase(admin, basePurchase());
    const before = await prisma.purchase.findUniqueOrThrow({ where: { id } });
    await updatePurchase(admin, {
      purchaseId: id,
      expectedVersion: before.version,
      purchaseDate: before.purchaseDate.toISOString().slice(0, 10),
      supplierId: null,
      supplierName: null,
      supplierContactPerson: null,
      supplierPhone: null,
      supplierEmail: null,
      supplierAddress: null,
      supplierInvoiceNo: null,
      declaredTotal: null,
      extraCharge: null,
      note: null,
    });
    const after = await prisma.purchase.findUniqueOrThrow({ where: { id } });
    expect(after.supplierName).toBeNull();
    expect(after.supplierInvoiceNo).toBeNull();
  });

  it('refuses to edit a received or cancelled purchase', async () => {
    const { id } = await createPurchase(admin, basePurchase());
    await prisma.purchase.update({ where: { id }, data: { status: 'CANCELLED' } });
    const row = await prisma.purchase.findUniqueOrThrow({ where: { id } });
    await expect(
      updatePurchase(admin, {
        purchaseId: id,
        expectedVersion: row.version,
        purchaseDate: row.purchaseDate.toISOString().slice(0, 10),
        supplierId: null,
        supplierName: null,
        supplierContactPerson: null,
        supplierPhone: null,
        supplierEmail: null,
        supplierAddress: null,
        supplierInvoiceNo: null,
        declaredTotal: null,
        extraCharge: null,
        note: null,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  });
});

describe('purchases', () => {
  it('assigns sequential document numbers and starts PENDING', async () => {
    const first = await createPurchase(admin, basePurchase());
    const second = await createPurchase(admin, { ...basePurchase(), lines: [{ stockItemId: await makeProduct(unique('other')), quantity: 1, plannedUnitCost: '1.00' }] });
    expect(first.code).toMatch(/^PUR-\d{6}$/);
    expect(second.code).toMatch(/^PUR-\d{6}$/);
    expect(Number(second.code.slice(4))).toBe(Number(first.code.slice(4)) + 1);
    const purchase = await prisma.purchase.findUniqueOrThrow({ where: { id: first.id } });
    expect(purchase.status).toBe('PENDING');
  });

  it('receives stock and records the actual receipt cost without changing catalogue cost', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    const receipt = await receivePurchase(false, receiver, {
      purchaseId: purchase.id,
      receivedAt: '',
      note: null,
      overReceiptReason: null,
      lines: [{ purchaseLineId: line.id, quantity: 10, actualUnitCost: '520.00' }],
    });
    expect(receipt.code).toMatch(/^RCV-\d{6}$/);
    expect(receipt.overReceived).toBe(false);

    const balance = await prisma.inventoryStockBalance.findFirstOrThrow({ where: { stockItemId, storeId } });
    expect(balance.onHand).toBe(10);
    const updated = await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true } });
    expect(updated.status).toBe('RECEIVED');
    const receiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: receipt.receiptId } });
    expect(receiptLine.actualUnitCost.toString()).toBe('520');
    expect(receiptLine.lineTotal.toString()).toBe('5200');
    // Catalogue cost is untouched (manual only)
    const fixture = await prisma.stockItem.findUniqueOrThrow({ where: { id: stockItemId }, select: { product: { select: { purchaseCost: true } } } });
    expect(fixture.product.purchaseCost?.toString()).toBe('500');
    // Movement ledger references the purchase
    const movement = await prisma.inventoryMovement.findFirstOrThrow({ where: { stockItemId } });
    expect(movement.referenceNumber).toBe(purchase.code);
    expect(movement.movementType).toBe('PURCHASE_RECEIPT');
  });

  it('supports partial receipts and keeps the purchase PARTIALLY_RECEIVED', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    await receivePurchase(false, receiver, {
      purchaseId: purchase.id,
      receivedAt: '',
      note: null,
      overReceiptReason: null,
      lines: [{ purchaseLineId: line.id, quantity: 4, actualUnitCost: '500.00' }],
    });
    let purchaseRow = await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true } });
    expect(purchaseRow.status).toBe('PARTIALLY_RECEIVED');
    await receivePurchase(false, receiver, {
      purchaseId: purchase.id,
      receivedAt: '',
      note: null,
      overReceiptReason: null,
      lines: [{ purchaseLineId: line.id, quantity: 6, actualUnitCost: '500.00' }],
    });
    purchaseRow = await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true } });
    expect(purchaseRow.status).toBe('RECEIVED');
    const balance = await prisma.inventoryStockBalance.findFirstOrThrow({ where: { stockItemId, storeId } });
    expect(balance.onHand).toBe(10);
    expect(await prisma.purchaseReceipt.count({ where: { purchaseId: purchase.id } })).toBe(2);
  });

  it('blocks over-receipt without permission and requires a reason with permission', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    await expect(
      receivePurchase(false, receiver, {
        purchaseId: purchase.id,
        receivedAt: '',
        note: null,
        overReceiptReason: 'supplier sent extra',
        lines: [{ purchaseLineId: line.id, quantity: 12, actualUnitCost: '500.00' }],
      }),
    ).rejects.toThrow(/receive_over/);

    await expect(
      receivePurchase(true, admin, {
        purchaseId: purchase.id,
        receivedAt: '',
        note: null,
        overReceiptReason: null,
        lines: [{ purchaseLineId: line.id, quantity: 12, actualUnitCost: '500.00' }],
      }),
    ).rejects.toThrow(/reason is required/i);

    const receipt = await receivePurchase(true, admin, {
      purchaseId: purchase.id,
      receivedAt: '',
      note: null,
      overReceiptReason: 'Supplier shipped two extra pairs',
      lines: [{ purchaseLineId: line.id, quantity: 12, actualUnitCost: '500.00' }],
    });
    expect(receipt.overReceived).toBe(true);
    const receiptLine = await prisma.purchaseReceiptLine.findFirstOrThrow({ where: { receiptId: receipt.receiptId } });
    expect(receiptLine.quantity).toBe(10);
    expect(receiptLine.overQuantity).toBe(2);
    const balance = await prisma.inventoryStockBalance.findFirstOrThrow({ where: { stockItemId, storeId } });
    expect(balance.onHand).toBe(12);
    const activity = await prisma.activityLog.findFirstOrThrow({ where: { action: 'PURCHASE_RECEIVED_OVER' } });
    expect(activity.reason).toContain('extra');
  });

  it('refuses to cancel a purchase that has receipts', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    await receivePurchase(false, receiver, {
      purchaseId: purchase.id,
      receivedAt: '',
      note: null,
      overReceiptReason: null,
      lines: [{ purchaseLineId: line.id, quantity: 2, actualUnitCost: '500.00' }],
    });
    await expect(cancelPurchase(admin, purchase.id, 'changed my mind')).rejects.toThrow(/cannot be cancelled/i);
  });

  it('cancels unreceived purchases only once and logs the reason', async () => {
    const purchase = await createPurchase(admin, basePurchase());
    await cancelPurchase(admin, purchase.id, 'supplier cancelled the order');
    const row = await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id }, select: { status: true, cancelReason: true } });
    expect(row.status).toBe('CANCELLED');
    expect(row.cancelReason).toContain('supplier');
    // Idempotent no-op on a second cancel
    await cancelPurchase(admin, purchase.id, 'again');
    expect((await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id } })).cancelReason).toContain('supplier');
  });

  it('rejects duplicate items in one purchase', async () => {
    await expect(
      createPurchase(admin, {
        ...basePurchase(),
        lines: [
          { stockItemId, quantity: 1, plannedUnitCost: '1.00' },
          { stockItemId, quantity: 2, plannedUnitCost: '1.00' },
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

  it('rejects receiving more than ordered even when the line already has receipts', async () => {
    const purchase = await createPurchase(admin, {
      ...basePurchase(),
      lines: [
        { stockItemId, quantity: 3, plannedUnitCost: '100.00' },
      ],
    });
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    await receivePurchase(false, receiver, {
      purchaseId: purchase.id,
      receivedAt: '',
      note: null,
      overReceiptReason: null,
      lines: [{ purchaseLineId: line.id, quantity: 2, actualUnitCost: '100.00' }],
    });
    await expect(
      receivePurchase(false, receiver, {
        purchaseId: purchase.id,
        receivedAt: '',
        note: null,
        overReceiptReason: null,
        lines: [{ purchaseLineId: line.id, quantity: 2, actualUnitCost: '100.00' }],
      }),
    ).rejects.toThrow(/exceed/i);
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
      purchaseCost: null,
      lowStockThreshold: null,
      isFeatured: false,
      primaryImage: null,
      images: [],
      seoTitle: null,
      seoDescription: null,
      attributeIds: [colour.id],
      variants: [
        { sku: unique('VPB').toUpperCase(), attributeValueIds: { [colour.id]: colour.values[0]!.id }, sellingPrice: '1500.00', purchaseCost: '900.00', isActive: true },
        { sku: unique('VPN').toUpperCase(), attributeValueIds: { [colour.id]: colour.values[1]!.id }, sellingPrice: '1500.00', purchaseCost: '900.00', isActive: true },
      ],
    });
    const items = await prisma.stockItem.findMany({ where: { productId: id }, orderBy: { createdAt: 'asc' } });
    const navy = items.find((item) => item.variantLabel === 'Navy')!;
    const purchase = await createPurchase(admin, {
      ...basePurchase(),
      lines: [{ stockItemId: navy.id, quantity: 5, plannedUnitCost: '880.00' }],
    });
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    await receivePurchase(false, receiver, {
      purchaseId: purchase.id,
      receivedAt: '',
      note: null,
      overReceiptReason: null,
      lines: [{ purchaseLineId: line.id, quantity: 5, actualUnitCost: '880.00' }],
    });
    const balances = await prisma.inventoryStockBalance.findMany({ where: { storeId }, select: { stockItemId: true, onHand: true } });
    expect(balances).toHaveLength(1);
    expect(balances[0]?.stockItemId).toBe(navy.id);
    expect(balances[0]?.onHand).toBe(5);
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
      purchaseCost: null,
      lowStockThreshold: null,
      isFeatured: false,
      primaryImage: null,
      images: [],
      seoTitle: null,
      seoDescription: null,
      attributeIds: [colour.id],
      variants: [{
        sku: unique('PIMGB').toUpperCase(),
        attributeValueIds: { [colour.id]: colour.values[0]!.id },
        sellingPrice: '800.00',
        purchaseCost: null,
        isActive: true,
        imageUrl: null,
      }],
    });
    const item = await prisma.stockItem.findFirstOrThrow({ where: { productId } });
    const legacyImage = 'https://cdn/purchase-legacy.jpg';
    await prisma.stockItem.update({ where: { id: item.id }, data: { imageUrl: legacyImage } });
    const purchase = await createPurchase(admin, {
      ...basePurchase(),
      lines: [{ stockItemId: item.id, quantity: 1, plannedUnitCost: '100.00' }],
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

describe('purchase product list (spec 5)', () => {
  it('drops variants left at zero instead of saving empty lines', async () => {
    const second = await makeProduct(unique('Zero variant'));
    const purchase = await createPurchase(admin, {
      ...basePurchase(),
      lines: [
        { stockItemId, quantity: 3, plannedUnitCost: '500.00' },
        { stockItemId: second, quantity: 0, plannedUnitCost: '400.00' },
      ],
    });
    const lines = await prisma.purchaseLine.findMany({ where: { purchaseId: purchase.id } });
    expect(lines).toHaveLength(1);
    expect(lines[0]?.quantity).toBe(3);
  });

  it('rejects a purchase where every variant sits at zero', async () => {
    await expect(
      createPurchase(admin, {
        ...basePurchase(),
        lines: [{ stockItemId, quantity: 0, plannedUnitCost: null }],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('falls back to the variant then product purchase cost when none is typed', async () => {
    // The factory product carries a purchase cost, so a blank line inherits it.
    const purchase = await createPurchase(admin, {
      ...basePurchase(),
      lines: [{ stockItemId, quantity: 2, plannedUnitCost: null }],
    });
    const line = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    expect(line.plannedUnitCost?.toFixed(2)).toBe('500.00');
  });

  it('never rewrites the product master when a base cost is typed', async () => {
    const before = await prisma.product.findFirstOrThrow({ where: { stockItems: { some: { id: stockItemId } } } });
    await createPurchase(admin, {
      ...basePurchase(),
      lines: [{ stockItemId, quantity: 1, plannedUnitCost: '999.00' }],
    });
    const after = await prisma.product.findUniqueOrThrow({ where: { id: before.id } });
    expect(after.purchaseCost?.toFixed(2)).toBe(before.purchaseCost?.toFixed(2));
  });
});
