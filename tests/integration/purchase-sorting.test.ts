import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';

import { createTestClient } from './setup';
import { createAttribute, createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { createPurchase } from '@/features/purchases/server';
import { loadPurchaseDetailPage } from '@/features/purchases/server';
import { listPurchasePickerProducts, purchasePickerProduct } from '@/features/purchases/application/queries/picker';

/**
 * The ONE purchase ordering, verified end to end against the database:
 *
 *   - base products order by BASE SKU (never title), applied in SQL BEFORE
 *     skip/take so every picker page continues the same order;
 *   - variants order by their attribute VALUES with the same axis precedence
 *     the variant generator used for SKU labels (ProductAttribute
 *     imagePriority asc, attributeId asc) — the first attribute dominates
 *     every later one, values compare case-insensitively and numerically,
 *     and the full SKU is the final tie-break;
 *   - the detail page's receipt-management line list (confirm dialog, draft
 *     item editor, extra-received select) shares that order, with every
 *     line's own id, quantities and costs untouched.
 */

let prisma: PrismaClient;
let actor: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let categoryId: string;
let colourId: string;
let sizeId: string;
let valueIds: Record<string, string>;

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  actor = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma)).id;
  categoryId = (await createCategory(prisma)).id;
  const colour = await createAttribute(prisma, 'Colour', ['Black', 'Red']);
  const size = await createAttribute(prisma, 'Size', ['2', '10', '34', '36']);
  colourId = colour.id;
  sizeId = size.id;
  valueIds = {
    Black: colour.values[0]!.id,
    Red: colour.values[1]!.id,
    '2': size.values[0]!.id,
    '10': size.values[1]!.id,
    '34': size.values[2]!.id,
    '36': size.values[3]!.id,
  };
});

function productInput(overrides: Record<string, unknown> = {}) {
  return {
    title: unique('Sort item'),
    baseSku: unique('SRT').toUpperCase(),
    productType: 'REGULAR' as const,
    categoryId,
    brandId: null,
    description: null,
    sellingPrice: '1000.00',
    discountPrice: null,
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [],
    variants: [],
    ...overrides,
  };
}

async function makeProduct(overrides: Record<string, unknown> = {}): Promise<string> {
  const { id } = await createProduct(actor, productInput(overrides) as never);
  return id;
}

async function stockItemIdFor(productId: string, sku: string): Promise<string> {
  return (await prisma.stockItem.findFirstOrThrow({ where: { productId, sku } })).id;
}

describe('purchase picker ordering (base SKU, in the database)', () => {
  it('orders pages by base SKU — titles never order, and pages continue the sequence', async () => {
    const token = unique('PG').toUpperCase();
    // Create products whose TITLES are ordered opposite to their base SKUs.
    const titles = ['Zulu', 'Yankee', 'X-ray', 'Whiskey', 'Victor', 'Uniform', 'Tango'];
    for (let index = 0; index < titles.length; index += 1) {
      await makeProduct({
        baseSku: `${token}-${String(index + 1).padStart(2, '0')}`,
        title: titles[index]!,
      });
    }

    const page1 = await listPurchasePickerProducts({ page: 1, pageSize: 3 });
    const page2 = await listPurchasePickerProducts({ page: 2, pageSize: 3 });
    const page3 = await listPurchasePickerProducts({ page: 3, pageSize: 3 });
    const mine = [...page1.rows, ...page2.rows, ...page3.rows].filter((row) => row.baseSku.startsWith(`${token}-`));

    expect(mine).toHaveLength(7);
    const skus = mine.map((row) => row.baseSku);
    const expected = Array.from({ length: 7 }, (_, index) => `${token}-${String(index + 1).padStart(2, '0')}`);
    expect(skus).toEqual(expected);
    // And each page carries no duplicates and no gaps.
    expect(page1.rows.map((row) => row.baseSku)).toEqual(expected.slice(0, 3));
    expect(page2.rows.map((row) => row.baseSku)).toEqual(expected.slice(3, 6));
    expect(page3.rows.map((row) => row.baseSku)).toEqual(expected.slice(6, 7));
  });

  it('a single-page list is still base-SKU ordered when titles would sort differently', async () => {
    const token = unique('SG').toUpperCase();
    await makeProduct({ baseSku: `${token}-B`, title: 'Aaa first alphabetically' });
    await makeProduct({ baseSku: `${token}-A`, title: 'Zzz last alphabetically' });
    const listing = await listPurchasePickerProducts({ page: 1, pageSize: 50 });
    const skus = listing.rows.map((row) => row.baseSku).filter((sku) => sku.startsWith(`${token}-`));
    expect(skus).toEqual([`${token}-A`, `${token}-B`]);
  });
});

describe('purchase picker variant ordering (generation attribute precedence)', () => {
  async function makeVariantProduct(): Promise<string> {
    const id = await makeProduct({
      productType: 'VARIANT',
      attributeIds: [colourId, sizeId],
      // Created deliberately out of order; the picker must re-order.
      variants: [
        { sku: 'VP-RED-2', label: 'Red / 2', attributeValueIds: { [colourId]: valueIds.Red!, [sizeId]: valueIds['2']! }, sellingPrice: '10.00', cost: '5.00', isActive: true },
        { sku: 'VP-BLACK-34', label: 'Black / 34', attributeValueIds: { [colourId]: valueIds.Black!, [sizeId]: valueIds['34']! }, sellingPrice: '10.00', cost: '5.00', isActive: true },
        { sku: 'VP-BLACK-NOSIZE', label: 'Black', attributeValueIds: { [colourId]: valueIds.Black! }, sellingPrice: '10.00', cost: '5.00', isActive: true },
        { sku: 'VP-RED-10', label: 'Red / 10', attributeValueIds: { [colourId]: valueIds.Red!, [sizeId]: valueIds['10']! }, sellingPrice: '10.00', cost: '5.00', isActive: true },
        { sku: 'VP-BLACK-2', label: 'Black / 2', attributeValueIds: { [colourId]: valueIds.Black!, [sizeId]: valueIds['2']! }, sellingPrice: '10.00', cost: '5.00', isActive: true },
        { sku: 'VP-RED-36', label: 'Red / 36', attributeValueIds: { [colourId]: valueIds.Red!, [sizeId]: valueIds['36']! }, sellingPrice: '10.00', cost: '5.00', isActive: true },
      ],
    });
    // Colour leads the SKU labels: imagePriority 0 before Size's 1.
    await prisma.productAttribute.update({
      where: { productId_attributeId: { productId: id, attributeId: colourId } },
      data: { imagePriority: 0 },
    });
    await prisma.productAttribute.update({
      where: { productId_attributeId: { productId: id, attributeId: sizeId } },
      data: { imagePriority: 1 },
    });
    return id;
  }

  it('the first attribute dominates: Black sizes ascend before Red, sizes compare numerically', async () => {
    const id = await makeVariantProduct();
    const detail = await purchasePickerProduct(id);
    expect(detail!.variants.map((variant) => variant.sku)).toEqual([
      // Black first (axis 1), then by size numerically (axis 2)…
      'VP-BLACK-2',
      'VP-BLACK-34',
      // …the variant with NO size value ranks last within its colour…
      'VP-BLACK-NOSIZE',
      // …then Red as a group.
      'VP-RED-2',
      'VP-RED-10',
      'VP-RED-36',
    ]);
    // Chips read in generation precedence order: colour, then size.
    expect(detail!.variants[0]!.chips).toEqual(['Black', '2']);
    expect(detail!.variants[2]!.chips).toEqual(['Black']);
  });

  it('a regular (single default variant) product has exactly its default row', async () => {
    const id = await makeProduct({ productType: 'VARIANT', variants: [
      { sku: 'RG-DEF', label: null, attributeValueIds: {}, sellingPrice: '10.00', cost: '5.00', isActive: true },
    ] });
    const detail = await purchasePickerProduct(id);
    expect(detail!.variants.map((variant) => variant.sku)).toEqual(['RG-DEF']);
    expect(detail!.variants[0]!.chips).toEqual([]);
  });
});

describe('purchase detail: receipt-management lines share the same order', () => {
  it('receiptPurchaseLines follow product-then-variant order regardless of PurchaseLine.position', async () => {
    const token = unique('DT').toUpperCase();
    const productA = await makeProduct({
      baseSku: `${token}-A`,
      productType: 'VARIANT',
      attributeIds: [colourId, sizeId],
      variants: [
        { sku: 'DT-A-RED-2', label: 'Red / 2', attributeValueIds: { [colourId]: valueIds.Red!, [sizeId]: valueIds['2']! }, sellingPrice: '10.00', cost: '5.00', isActive: true },
        { sku: 'DT-A-BLACK-34', label: 'Black / 34', attributeValueIds: { [colourId]: valueIds.Black!, [sizeId]: valueIds['34']! }, sellingPrice: '10.00', cost: '5.00', isActive: true },
      ],
    });
    const productB = await makeProduct({ baseSku: `${token}-B`, productType: 'VARIANT', variants: [
      { sku: 'DT-B-DEF', label: null, attributeValueIds: {}, sellingPrice: '10.00', cost: '5.00', isActive: true },
    ] });
    await prisma.productAttribute.update({
      where: { productId_attributeId: { productId: productA, attributeId: colourId } },
      data: { imagePriority: 0 },
    });
    await prisma.productAttribute.update({
      where: { productId_attributeId: { productId: productA, attributeId: sizeId } },
      data: { imagePriority: 1 },
    });

    const stockA = await stockItemIdFor(productA, 'DT-A-BLACK-34');
    const stockRed = await stockItemIdFor(productA, 'DT-A-RED-2');
    const stockB = await stockItemIdFor(productB, 'DT-B-DEF');

    // Deliberately scrambled insertion order (this becomes PurchaseLine.position).
    const purchase = await createPurchase(actor, {
      storeId,
      purchaseDate: '',
      vendorId: null,
      vendorName: 'Acme Supply',
      vendorContactPerson: null,
      vendorPhone: null,
      vendorEmail: null,
      vendorAddress: null,
      invoiceNo: null,
      declaredTotal: null,
      extraCharge: null,
      note: null,
      lines: [
        { stockItemId: stockB, quantity: 4, unitCost: '5.00' },
        { stockItemId: stockRed, quantity: 3, unitCost: '5.00' },
        { stockItemId: stockA, quantity: 2, unitCost: '5.00' },
      ],
      idempotencyKey: unique('purchase-sort'),
    });

    const page = await loadPurchaseDetailPage(purchase.id, actor);
    const skus = page.receiptPurchaseLines.map((line) => line.sku);
    expect(skus).toEqual(['DT-A-BLACK-34', 'DT-A-RED-2', 'DT-B-DEF']);
    // Every line keeps its own identity and numbers.
    const bySku = new Map(page.receiptPurchaseLines.map((line) => [line.sku, line]));
    expect(bySku.get('DT-A-BLACK-34')!.orderedQuantity).toBe(2);
    expect(bySku.get('DT-A-RED-2')!.orderedQuantity).toBe(3);
    expect(bySku.get('DT-B-DEF')!.orderedQuantity).toBe(4);
    expect(bySku.get('DT-B-DEF')!.id).toBeTruthy();
  });
});
