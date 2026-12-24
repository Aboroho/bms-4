import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createStore, createUserContext, resetDatabase, stockIn, unique } from '../helpers/factories';
import {
  activateProduct,
  countActiveProducts,
  createProduct,
  deactivateProduct,
  duplicateProduct,
  getProductDetail,
  updateProduct,
} from '@/features/catalogue/server';
import { listProducts, searchStockItems } from '@/features/catalogue/application/queries';
import { isValidEan13 } from '@/lib/barcode';
import { NotFoundError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Product duplication end to end.
 *
 * Duplication is a direct action that creates a brand-new catalogue record:
 * catalogue information is copied, identifiers and every transactional record
 * are NOT. The duplicate is always inactive, gets a unique SOURCE-COPY SKU and
 * a unique slug, and product/variant barcodes are freshly generated — never
 * copied. Stock quantities, balances, movements, order/purchase/transfer
 * history stay with the source.
 */

let prisma: PrismaClient;
let admin: SessionUser & { name: string };
let categoryId: string;

const richDoc = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text, marks: [{ type: 'bold' }] }] }],
});

const baseInput = (overrides: Record<string, unknown> = {}) => ({
  title: unique('Duplicate me'),
  baseSku: unique('DUP').toUpperCase(),
  productType: 'REGULAR' as const,
  categoryId,
  brandId: null,
  description: null,
  sellingPrice: '750.00',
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
});

beforeAll(() => {
  prisma = createTestClient();
});
afterAll(async () => {
  await prisma.$disconnect();
});
beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  categoryId = (await createCategory(prisma, unique('Bags'))).id;
});

describe('duplicating a regular product', () => {
  it('copies the catalogue information into a new inactive record with fresh identifiers', async () => {
    const brand = await prisma.brand.create({ data: { name: unique('Brand'), slug: unique('brand') } });
    const source = await createProduct(admin, baseInput({
      title: 'Leather tote',
      baseSku: 'TOTE-1',
      brandId: brand.id,
      shortDescriptionContent: richDoc('Roomy tote.'),
      descriptionContent: richDoc('Full-grain leather tote.'),
      discountPrice: '700.00',
      lowStockThreshold: 5,
      isFeatured: true,
      primaryImage: '/api/uploads/primary.png',
      images: [{ url: '/api/uploads/primary.png', alt: 'front' }, { url: '/api/uploads/side.png' }],
      seoTitle: 'Leather tote SEO',
      seoDescription: 'Buy the tote',
      socialTitle: 'Tote on social',
      socialDescription: 'Great tote',
      socialImage: '/api/uploads/social.png',
      weightGrams: 480,
      productLengthMm: 300,
      countryOfOrigin: 'Bangladesh',
      warrantyMonths: 12,
      warrantyDetails: 'One year',
      specifications: [{ label: 'Material', value: 'Leather' }],
      tags: [{ label: 'leather' }, { label: 'tote' }],
    }) as never);

    const { id: duplicateId } = await duplicateProduct(admin, source.id);
    expect(duplicateId).not.toBe(source.id);

    const original = await prisma.product.findUniqueOrThrow({
      where: { id: source.id },
      include: { images: true, specifications: true, tags: true, stockItems: true },
    });
    const duplicate = await prisma.product.findUniqueOrThrow({
      where: { id: duplicateId },
      include: { images: true, specifications: true, tags: true, stockItems: true },
    });

    // Copied catalogue information.
    expect(duplicate.title).toBe('Leather tote');
    expect(duplicate.categoryId).toBe(categoryId);
    expect(duplicate.brandId).toBe(brand.id);
    expect(duplicate.productType).toBe('REGULAR');
    expect(duplicate.sellingPrice.toString()).toBe('750');
    expect(duplicate.discountPrice?.toString()).toBe('700');
    expect(duplicate.lowStockThreshold).toBe(5);
    expect(duplicate.isFeatured).toBe(true);
    expect(duplicate.primaryImage).toBe('/api/uploads/primary.png');
    expect(duplicate.images.map((image) => image.url).sort()).toEqual(['/api/uploads/primary.png', '/api/uploads/side.png']);
    expect(duplicate.shortDescriptionHtml).toContain('<strong>Roomy tote.</strong>');
    expect(duplicate.shortDescription).toBe('Roomy tote.');
    expect(duplicate.descriptionHtml).toContain('<strong>Full-grain leather tote.</strong>');
    expect(duplicate.description).toContain('Full-grain leather tote.');
    expect(duplicate.seoTitle).toBe('Leather tote SEO');
    expect(duplicate.seoDescription).toBe('Buy the tote');
    expect(duplicate.socialTitle).toBe('Tote on social');
    expect(duplicate.socialImage).toBe('/api/uploads/social.png');
    expect(duplicate.weightGrams).toBe(480);
    expect(duplicate.productLengthMm).toBe(300);
    expect(duplicate.countryOfOrigin).toBe('Bangladesh');
    expect(duplicate.warrantyMonths).toBe(12);
    expect(duplicate.specifications.map((specification) => `${specification.label}:${specification.value}`)).toEqual(['Material:Leather']);
    expect(duplicate.tags.map((tag) => tag.label).sort()).toEqual(['leather', 'tote']);

    // New identity: unique SOURCE-COPY SKU, unique slug, always inactive.
    expect(duplicate.baseSku).toBe('TOTE-1-COPY');
    expect(duplicate.slug).not.toBe(original.slug);
    expect(duplicate.slug.startsWith(original.slug)).toBe(true);
    expect(duplicate.status).toBe('INACTIVE');
    expect(duplicate.archivedAt).toBeNull();

    // Fresh sellable item: new SKU, fresh generated barcode, deactivated, zero stock.
    expect(duplicate.stockItems).toHaveLength(1);
    const sourceItem = original.stockItems[0];
    const duplicateItem = duplicate.stockItems[0];
    expect(duplicateItem.sku).toBe('TOTE-1-COPY');
    expect(duplicateItem.sku).not.toBe(sourceItem.sku);
    expect(duplicateItem.barcode).toBeTruthy();
    expect(isValidEan13(duplicateItem.barcode!)).toBe(true);
    expect(duplicateItem.barcode).not.toBe(sourceItem.barcode);
    expect(duplicateItem.isActive).toBe(false);
    expect(duplicateItem.lowStockThreshold).toBe(5);
    expect(duplicateItem.currentCost).toBeNull();

    // No stock quantities, balances or movements are ever copied.
    expect(await prisma.inventoryBalance.count({ where: { stockItemId: duplicateItem.id } })).toBe(0);
    expect(await prisma.inventoryMovement.count({ where: { stockItemId: duplicateItem.id } })).toBe(0);
    expect(await prisma.orderLine.count({ where: { stockItemId: duplicateItem.id } })).toBe(0);
    expect(await prisma.purchaseLine.count({ where: { stockItemId: duplicateItem.id } })).toBe(0);
    expect(await prisma.transferLine.count({ where: { stockItemId: duplicateItem.id } })).toBe(0);
  });

  it('adds an incremental suffix when duplicating repeatedly and never collides with any SKU', async () => {
    const source = await createProduct(admin, baseInput({ baseSku: 'MUG-1' }) as never);
    const first = await duplicateProduct(admin, source.id);
    const second = await duplicateProduct(admin, source.id);
    const firstProduct = await prisma.product.findUniqueOrThrow({ where: { id: first.id } });
    const secondProduct = await prisma.product.findUniqueOrThrow({ where: { id: second.id } });
    expect(firstProduct.baseSku).toBe('MUG-1-COPY');
    expect(secondProduct.baseSku).toBe('MUG-1-COPY2');
    expect(firstProduct.slug).not.toBe(secondProduct.slug);

    // Duplicating the duplicate continues the chain without colliding.
    const third = await duplicateProduct(admin, first.id);
    const thirdProduct = await prisma.product.findUniqueOrThrow({ where: { id: third.id } });
    expect(thirdProduct.baseSku).toBe('MUG-1-COPY-COPY');
  });

  it('duplicates a product that carries stock without copying quantities or balances', async () => {
    const store = await createStore(prisma);
    const source = await createProduct(admin, baseInput({ baseSku: 'STOCKED-1' }) as never);
    const sourceItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: source.id } });
    await stockIn(prisma, { storeId: store.id, stockItemId: sourceItem.id, quantity: 25 });

    const { id: duplicateId } = await duplicateProduct(admin, source.id);
    const duplicateItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: duplicateId } });
    expect(await prisma.inventoryBalance.count({ where: { stockItemId: duplicateItem.id } })).toBe(0);
    expect(await prisma.inventoryMovement.count({ where: { stockItemId: duplicateItem.id } })).toBe(0);
    // The source keeps its stock untouched.
    const sourceBalances = await prisma.inventoryBalance.findMany({ where: { stockItemId: sourceItem.id } });
    expect(sourceBalances.some((balance) => balance.quantity === 25)).toBe(true);
  });

  it('rejects an unknown product', async () => {
    await expect(duplicateProduct(admin, 'missing-product')).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('duplicating a variant product', () => {
  async function makeVariantProduct() {
    const colour = await createAttribute(prisma, 'Colour', ['Red', 'Blue'], { supportsImages: true });
    return createProduct(admin, baseInput({
      baseSku: unique('SHIRT').toUpperCase(),
      productType: 'VARIANT',
      sellingPrice: '900.00',
      lowStockThreshold: 4,
      attributeIds: [colour.id],
      attributeImages: [
        { attributeId: colour.id, attributeValueId: colour.values[0].id, imageUrl: '/api/uploads/red.png' },
      ],
      variants: [
        { sku: `SHIRT-RED-${unique('x').toUpperCase()}`, label: null, attributeValueIds: { [colour.id]: colour.values[0].id }, sellingPrice: '950.00', discountPrice: null, discountDisabled: false, lowStockThreshold: 2, cost: null, imageUrl: null, isActive: true },
        { sku: `SHIRT-BLUE-${unique('x').toUpperCase()}`, label: null, attributeValueIds: { [colour.id]: colour.values[1].id }, sellingPrice: null, discountPrice: null, discountDisabled: true, lowStockThreshold: null, cost: null, imageUrl: '/api/uploads/blue-variant.png', isActive: false },
      ],
    }) as never);
  }

  it('regenerates variant SKUs and barcodes from the new product SKU and preserves variant settings', async () => {
    const source = await makeVariantProduct();
    const sourceVariants = await prisma.productVariant.findMany({
      where: { productId: source.id },
      include: { attributes: true, stockItem: true },
      orderBy: { position: 'asc' },
    });
    const sourceProduct = await prisma.product.findUniqueOrThrow({ where: { id: source.id } });

    const { id: duplicateId } = await duplicateProduct(admin, source.id);
    const duplicate = await prisma.product.findUniqueOrThrow({ where: { id: duplicateId } });
    const duplicateVariants = await prisma.productVariant.findMany({
      where: { productId: duplicateId },
      include: { attributes: true, stockItem: true },
      orderBy: { position: 'asc' },
    });

    expect(duplicate.productType).toBe('VARIANT');
    expect(duplicate.baseSku).toBe(`${sourceProduct.baseSku}-COPY`);
    expect(duplicateVariants).toHaveLength(2);

    const sourceSkus = new Set(sourceVariants.map((variant) => variant.sku));
    const sourceBarcodes = new Set(sourceVariants.map((variant) => variant.barcode));
    for (const [index, variant] of duplicateVariants.entries()) {
      const sourceVariant = sourceVariants[index];
      // Regenerated SKU derived from the NEW product SKU and the combination label.
      expect(variant.sku.startsWith(duplicate.baseSku)).toBe(true);
      expect(variant.sku).not.toBe(sourceVariant.sku);
      expect(sourceSkus.has(variant.sku)).toBe(false);
      // Fresh, valid, never-copied barcode (shared with its own stock item).
      expect(variant.barcode).toBeTruthy();
      expect(isValidEan13(variant.barcode!)).toBe(true);
      expect(sourceBarcodes.has(variant.barcode)).toBe(false);
      expect(variant.stockItem?.barcode).toBe(variant.barcode);
      expect(variant.stockItem?.sku).toBe(variant.sku);
      // Settings preserved: prices, discount choice, threshold override, active flag, label.
      expect(variant.label).toBe(sourceVariant.label);
      expect(variant.sellingPrice?.toString() ?? null).toBe(sourceVariant.sellingPrice?.toString() ?? null);
      expect(variant.discountDisabled).toBe(sourceVariant.discountDisabled);
      expect(variant.lowStockThreshold).toBe(sourceVariant.lowStockThreshold);
      expect(variant.isActive).toBe(sourceVariant.isActive);
      expect(variant.imageUrl).toBe(sourceVariant.imageUrl);
      // Combination links copied with fresh rows.
      expect(variant.attributes.map((attribute) => attribute.attributeValueId).sort())
        .toEqual(sourceVariant.attributes.map((attribute) => attribute.attributeValueId).sort());
      // Threshold inheritance on the stock item preserved; no stock at all.
      expect(variant.stockItem?.lowStockThreshold ?? null).toBe(sourceVariant.stockItem?.lowStockThreshold ?? null);
      expect(variant.stockItem?.isActive).toBe(false);
      expect(await prisma.inventoryBalance.count({ where: { stockItemId: variant.stockItem!.id } })).toBe(0);
      expect(await prisma.inventoryMovement.count({ where: { stockItemId: variant.stockItem!.id } })).toBe(0);
    }

    // Per-value attribute images are copied onto fresh attribute rows.
    const duplicateAttributes = await prisma.productAttribute.findMany({
      where: { productId: duplicateId },
      include: { values: true },
    });
    expect(duplicateAttributes).toHaveLength(1);
    expect(duplicateAttributes[0].values.some((value) => value.imageUrl === '/api/uploads/red.png')).toBe(true);
  });

  it('never reuses a source variant SKU even when it looks like a generated one', async () => {
    const source = await makeVariantProduct();
    const sourceProduct = await prisma.product.findUniqueOrThrow({ where: { id: source.id } });
    // Take the SKU the generator WOULD produce for the Red variant and give it
    // to an unrelated existing product, forcing the uniqueness loop.
    const blockedSku = `${sourceProduct.baseSku}-COPY-RED`;
    const blocker = await createProduct(admin, baseInput({
      baseSku: blockedSku,
      title: 'Blocker product',
    }) as never);

    const { id: duplicateId } = await duplicateProduct(admin, source.id);
    const duplicateVariants = await prisma.productVariant.findMany({ where: { productId: duplicateId } });
    expect(duplicateVariants.some((variant) => variant.sku === blockedSku)).toBe(false);
    expect(new Set(duplicateVariants.map((variant) => variant.sku)).size).toBe(duplicateVariants.length);
    expect(blocker.id).toBeTruthy();
  });
});

describe('inactive duplicates stay out of every workflow until activated', () => {
  it('appears on the Product List only, and activation restores normal behaviour', async () => {
    const source = await createProduct(admin, baseInput({ baseSku: 'VIS-1', title: 'Visible source' }) as never);
    const { id: duplicateId } = await duplicateProduct(admin, source.id);

    // Product List: visible under ALL and under the INACTIVE filter.
    const all = await listProducts({ page: 1, pageSize: 50 });
    expect(all.rows.map((row) => row.id)).toContain(duplicateId);
    const inactive = await listProducts({ status: 'INACTIVE', page: 1, pageSize: 50 });
    expect(inactive.rows.map((row) => row.id)).toEqual([duplicateId]);

    // Excluded from sellable-item search and the active-product dashboard count.
    const found = await searchStockItems('VIS-1', null, 20);
    expect(found.every((item) => item.productId !== duplicateId)).toBe(true);
    expect(await countActiveProducts()).toBe(1);

    // Detail page data still loads for management.
    const detail = await getProductDetail(duplicateId, admin);
    expect(detail.status).toBe('INACTIVE');

    // Activation flips the existing record status and re-enables its stock item.
    await activateProduct(admin, duplicateId);
    const activated = await prisma.product.findUniqueOrThrow({ where: { id: duplicateId }, include: { stockItems: true } });
    expect(activated.status).toBe('ACTIVE');
    expect(activated.stockItems.every((item) => item.isActive)).toBe(true);
    expect(await countActiveProducts()).toBe(2);

    // Deactivation returns it to the inactive mechanism again.
    await deactivateProduct(admin, duplicateId, 'Testing the lifecycle');
    const deactivated = await prisma.product.findUniqueOrThrow({ where: { id: duplicateId }, include: { stockItems: true } });
    expect(deactivated.status).toBe('INACTIVE');
    expect(deactivated.stockItems.every((item) => !item.isActive)).toBe(true);
  });

  it('rich short descriptions round-trip through duplication and updates still work normally', async () => {
    const source = await createProduct(admin, baseInput({ baseSku: 'RICH-1' }) as never);
    const { id: duplicateId } = await duplicateProduct(admin, source.id);
    const before = await prisma.product.findUniqueOrThrow({ where: { id: duplicateId } });
    await updateProduct(admin, {
      ...baseInput({ title: 'Renamed duplicate' }),
      productId: duplicateId,
      expectedVersion: before.version,
    } as never);
    const updated = await prisma.product.findUniqueOrThrow({ where: { id: duplicateId } });
    expect(updated.title).toBe('Renamed duplicate');
    // Editing an inactive product does not silently activate it.
    expect(updated.status).toBe('INACTIVE');
  });
});
