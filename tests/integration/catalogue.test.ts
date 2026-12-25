import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createPurchaseMovementReference, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct, getProductDetail, setStockItemCost, updateProduct, updateProductPricing, updateVariantPricing } from '@/features/catalogue/server';
import { withTransaction } from '@/lib/db-utils';
import { applyMovements } from '@/features/inventory/server';
import { orderPickerProduct } from '@/features/orders/server';
import { listPurchasePickerProducts, purchasePickerProduct } from '@/features/purchases/server';
import { searchStockItems } from '@/features/catalogue/server';
import type { CreateProductInput } from '@/features/catalogue/shared';

let prisma: PrismaClient;
let user: Awaited<ReturnType<typeof createUserContext>>;
let otherUser: Awaited<ReturnType<typeof createUserContext>>;

beforeAll(async () => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  user = await createUserContext(prisma, { isSuperAdmin: true });
  otherUser = await createUserContext(prisma, { permissions: ['products.create'] });
});

function baseInput(overrides: Partial<CreateProductInput> & { categoryId: string }): CreateProductInput {
  return {
    title: unique('Product'),
    baseSku: unique('SKU').toUpperCase(),
    productType: 'REGULAR',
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
  } as CreateProductInput;
}

describe('regular products', () => {
  it('creates exactly one stock item with no variant and no cost source', async () => {
    const category = await createCategory(prisma);
    const input = baseInput({ categoryId: category.id });
    const { id } = await createProduct(user, input);

    const product = await prisma.product.findUniqueOrThrow({
      where: { id },
      select: { stockItems: true, variants: true },
    });
    expect(product.stockItems).toHaveLength(1);
    expect(product.stockItems[0]?.sku).toBe(input.baseSku);
    expect(product.stockItems[0]?.variantId).toBeNull();
    // Cost lives on the variant (policy §6); a regular product has neither.
    expect(product.variants).toHaveLength(0);
  });

  it('generates URL slugs, suffixes duplicates, and follows edited titles', async () => {
    const category = await createCategory(prisma);
    const title = 'Classic Leather Shoe';
    const first = await createProduct(user, baseInput({ categoryId: category.id, title }));
    const second = await createProduct(user, baseInput({ categoryId: category.id, title }));

    const firstProduct = await prisma.product.findUniqueOrThrow({ where: { id: first.id }, select: { slug: true, version: true } });
    const secondProduct = await prisma.product.findUniqueOrThrow({ where: { id: second.id }, select: { slug: true } });
    expect(firstProduct.slug).toBe('classic-leather-shoe');
    expect(secondProduct.slug).toBe('classic-leather-shoe-2');

    await updateProduct(user, {
      ...baseInput({ categoryId: category.id, title: 'Updated Leather Shoe', slug: 'updated-leather-shoe' }),
      productId: first.id,
      expectedVersion: firstProduct.version,
    });
    expect((await prisma.product.findUniqueOrThrow({ where: { id: first.id }, select: { slug: true } })).slug).toBe('updated-leather-shoe');
  });

  it('rejects a second product reusing the same base SKU', async () => {
    const category = await createCategory(prisma);
    const input = baseInput({ categoryId: category.id });
    await createProduct(user, input);
    await expect(createProduct(user, baseInput({ categoryId: category.id, baseSku: input.baseSku }))).rejects.toThrow(/already used/i);
  });

  it('redacts variant cost from actors without costs.view and refuses cost writes', async () => {
    const category = await createCategory(prisma);
    const noCost = await createUserContext(prisma, { permissions: ['products.view', 'products.create'] });
    const colour = await createAttribute(prisma, 'Colour', ['Black']);
    const { id } = await createProduct(user, baseInput({
      categoryId: category.id,
      productType: 'VARIANT',
      attributeIds: [colour.id],
      variants: [{ sku: unique('COST').toUpperCase(), label: null, attributeValueIds: { [colour.id]: colour.values[0]!.id }, sellingPrice: '1000.00', cost: '600.00', isActive: true }],
    }));

    const hidden = await getProductDetail(id, noCost);
    expect(hidden.variants.map((variant) => variant.stockItem?.currentCost ?? null)).toEqual([null]);
    const visible = await getProductDetail(id, user);
    expect(visible.variants[0]?.stockItem?.currentCost?.toFixed(2)).toBe('600.00');

    // A caller without cost visibility cannot write one either.
    await expect(updateProduct(noCost, {
      ...baseInput({ categoryId: category.id }),
      productId: id,
      expectedVersion: 0,
      productType: 'VARIANT',
      attributeIds: [colour.id],
      variants: [{ id: visible.variants[0]!.id, sku: visible.variants[0]!.sku, label: null, attributeValueIds: { [colour.id]: colour.values[0]!.id }, sellingPrice: '1000.00', cost: '10.00', isActive: true }],
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('variant products', () => {
  it('creates one stock item per generated variant', async () => {
    const category = await createCategory(prisma);
    const colour = await createAttribute(prisma, 'Colour', ['Black', 'Navy']);
    const size = await createAttribute(prisma, 'Size', ['40', '41']);
    const variants = [
      { sku: `${unique('V')}-BLK-40`, attributeValueIds: { [colour.id]: colour.values[0]!.id, [size.id]: size.values[0]!.id }, sellingPrice: '1200.00', cost: '700.00', isActive: true },
      { sku: `${unique('V')}-BLK-41`, attributeValueIds: { [colour.id]: colour.values[0]!.id, [size.id]: size.values[1]!.id }, sellingPrice: '1200.00', cost: '700.00', isActive: true },
      { sku: `${unique('V')}-NVY-40`, attributeValueIds: { [colour.id]: colour.values[1]!.id, [size.id]: size.values[0]!.id }, sellingPrice: '1200.00', cost: '700.00', isActive: true },
    ];
    const { id } = await createProduct(
      user,
      baseInput({
        categoryId: category.id,
        productType: 'VARIANT',
        attributeIds: [colour.id, size.id],
        variants,
      }),
    );
    const product = await prisma.product.findUniqueOrThrow({
      where: { id },
      select: { stockItems: { select: { sku: true, variantId: true, variantLabel: true } }, variants: { select: { label: true } } },
    });
    expect(product.stockItems).toHaveLength(3);
    expect(product.stockItems.every((item) => item.variantId !== null)).toBe(true);
    expect(product.variants.map((variant) => variant.label).sort()).toEqual(['Black / 40', 'Black / 41', 'Navy / 40']);
  });

  /*
   * Attribute photos are the middle rung of the image ladder: they beat the
   * product image and lose to the variant's own. They are stored per attribute
   * value, so one photo of "Black" covers every Black variant.
   */
  describe('attribute and variant images', () => {
    const build = async () => {
      const category = await createCategory(prisma);
      // Only an image-capable attribute may supply a variant photo, so Colour
      // opts in here; Size stays a plain text attribute.
      const colour = await createAttribute(prisma, 'Colour', ['Black', 'Navy'], { supportsImages: true });
      const size = await createAttribute(prisma, 'Size', ['40', '41']);
      const variants = [
        { sku: `${unique('V')}-B40`, attributeValueIds: { [colour.id]: colour.values[0]!.id, [size.id]: size.values[0]!.id }, sellingPrice: '1200.00', cost: null, isActive: true },
        { sku: `${unique('V')}-N40`, attributeValueIds: { [colour.id]: colour.values[1]!.id, [size.id]: size.values[0]!.id }, sellingPrice: '1200.00', cost: null, isActive: true },
      ];
      return { category, colour, size, variants };
    };

    it('inherits the attribute photo when a variant has none', async () => {
      const { category, colour, size, variants } = await build();
      const { id } = await createProduct(
        user,
        baseInput({
          categoryId: category.id,
          productType: 'VARIANT',
          primaryImage: 'https://cdn/product.jpg',
          attributeIds: [colour.id, size.id],
          attributeImages: [{ attributeId: colour.id, attributeValueId: colour.values[0]!.id, imageUrl: 'https://cdn/black.jpg' }],
          variants,
        }),
      );
      const product = await prisma.product.findUniqueOrThrow({
        where: { id },
        select: { stockItems: { select: { sku: true, imageUrl: true } }, variants: { select: { sku: true, imageUrl: true } } },
      });
      // Black inherits its attribute photo...
      expect(product.stockItems.find((item) => item.sku.endsWith('B40'))?.imageUrl).toBe('https://cdn/black.jpg');
      // ...Navy has no attribute photo, so it falls back to the product image.
      expect(product.stockItems.find((item) => item.sku.endsWith('N40'))?.imageUrl).toBe('https://cdn/product.jpg');
      // The variant's own column stays empty: it owns nothing, it inherits.
      expect(product.variants.every((variant) => variant.imageUrl === null)).toBe(true);
    });

    it('uses the product image priority when several attribute values have photos', async () => {
      const category = await createCategory(prisma);
      const colour = await createAttribute(prisma, 'Colour priority', ['Black'], { supportsImages: true });
      const size = await createAttribute(prisma, 'Size priority', ['Large'], { supportsImages: true });
      // Global attribute order is deliberately the opposite of the product's
      // own image priority: the product must win, not the catalogue.
      await prisma.attribute.update({ where: { id: colour.id }, data: { position: 0 } });
      await prisma.attribute.update({ where: { id: size.id }, data: { position: 1 } });
      const sizeImage = 'https://cdn/size-first.jpg';
      const { id } = await createProduct(
        user,
        baseInput({
          categoryId: category.id,
          productType: 'VARIANT',
          primaryImage: 'https://cdn/product.jpg',
          attributeIds: [colour.id, size.id],
          attributePriorities: [
            { attributeId: size.id, imagePriority: 0 },
            { attributeId: colour.id, imagePriority: 1 },
          ],
          attributeImages: [
            { attributeId: colour.id, attributeValueId: colour.values[0]!.id, imageUrl: 'https://cdn/colour-second.jpg' },
            { attributeId: size.id, attributeValueId: size.values[0]!.id, imageUrl: sizeImage },
          ],
          // Deliberately reverse the input-object order from the product axis order.
          variants: [{
            sku: unique('VORDER').toUpperCase(),
            attributeValueIds: { [colour.id]: colour.values[0]!.id, [size.id]: size.values[0]!.id },
            sellingPrice: '1200.00',
            cost: null,
            isActive: true,
          }],
        }),
      );
      const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: id }, select: { imageUrl: true } });
      expect(stockItem.imageUrl).toBe(sizeImage);
      const picked = await orderPickerProduct(id);
      expect(picked!.variants[0]?.imageUrl).toBe(sizeImage);
    });

    it('lets a variant photo override the attribute photo', async () => {
      const { category, colour, size, variants } = await build();
      const { id } = await createProduct(
        user,
        baseInput({
          categoryId: category.id,
          productType: 'VARIANT',
          primaryImage: 'https://cdn/product.jpg',
          attributeIds: [colour.id, size.id],
          attributeImages: [{ attributeId: colour.id, attributeValueId: colour.values[0]!.id, imageUrl: 'https://cdn/black.jpg' }],
          variants: [{ ...variants[0]!, imageUrl: 'https://cdn/own-black.jpg' }, variants[1]!],
        }),
      );
      const product = await prisma.product.findUniqueOrThrow({
        where: { id },
        select: { stockItems: { select: { sku: true, imageUrl: true } } },
      });
      expect(product.stockItems.find((item) => item.sku.endsWith('B40'))?.imageUrl).toBe('https://cdn/own-black.jpg');
    });

    it('re-derives inherited images when an attribute photo changes on edit', async () => {
      const { category, colour, size, variants } = await build();
      const created = await createProduct(
        user,
        baseInput({
          categoryId: category.id,
          productType: 'VARIANT',
          primaryImage: 'https://cdn/product.jpg',
          attributeIds: [colour.id, size.id],
          variants,
        }),
      );
      const before = await prisma.stockItem.findFirstOrThrow({ where: { productId: created.id, sku: { endsWith: 'B40' } }, select: { imageUrl: true } });
      expect(before.imageUrl).toBe('https://cdn/product.jpg');

      await updateProduct(user, {
        ...baseInput({ categoryId: category.id }),
        productId: created.id,
        expectedVersion: 0,
        productType: 'VARIANT',
        primaryImage: 'https://cdn/product.jpg',
        attributeIds: [colour.id, size.id],
        attributeImages: [{ attributeId: colour.id, attributeValueId: colour.values[0]!.id, imageUrl: 'https://cdn/black.jpg' }],
        variants: (await prisma.productVariant.findMany({ where: { productId: created.id }, select: { id: true, sku: true, attributes: { select: { attributeId: true, attributeValueId: true } } } })).map((variant) => ({
          id: variant.id,
          sku: variant.sku,
          label: null,
          attributeValueIds: Object.fromEntries(variant.attributes.map((row) => [row.attributeId, row.attributeValueId])),
          sellingPrice: '1200.00',
          cost: null,
          imageUrl: null,
          isActive: true,
        })),
      });

      const after = await prisma.stockItem.findFirstOrThrow({ where: { productId: created.id, sku: { endsWith: 'B40' } }, select: { imageUrl: true } });
      expect(after.imageUrl).toBe('https://cdn/black.jpg');
    });

    /*
     * The order picker is what fills an order line's picture, so the ladder has
     * to hold there too — a product page showing the right photo while the order
     * screen shows none would be worse than no inheritance at all.
     */
    it('serves the inherited image to the order picker', async () => {
      const { category, colour, size, variants } = await build();
      const created = await createProduct(
        user,
        baseInput({
          categoryId: category.id,
          productType: 'VARIANT',
          primaryImage: 'https://cdn/product.jpg',
          attributeIds: [colour.id, size.id],
          attributeImages: [{ attributeId: colour.id, attributeValueId: colour.values[0]!.id, imageUrl: 'https://cdn/black.jpg' }],
          variants: [
            { ...variants[0]!, imageUrl: null },
            { ...variants[1]!, imageUrl: 'https://cdn/own-navy.jpg' },
          ],
        }),
      );
      const picked = await orderPickerProduct(created.id);
      const bySku = new Map(picked!.variants.map((variant) => [variant.sku, variant.imageUrl]));
      // The Black variant inherits the product-specific attribute photo; the
      // explicit Navy variant photo remains first in the priority ladder.
      expect(bySku.get(variants[0]!.sku)).toBe('https://cdn/black.jpg');
      expect(bySku.get(variants[1]!.sku)).toBe('https://cdn/own-navy.jpg');
    });

    it('uses the same image priority in purchase and flat-SKU pickers', async () => {
      const { category, colour, size, variants } = await build();
      const created = await createProduct(
        user,
        baseInput({
          categoryId: category.id,
          productType: 'VARIANT',
          primaryImage: 'https://cdn/product.jpg',
          attributeIds: [colour.id, size.id],
          attributeImages: [{ attributeId: colour.id, attributeValueId: colour.values[0]!.id, imageUrl: 'https://cdn/black.jpg' }],
          variants: [
            { ...variants[0]!, imageUrl: null },
            { ...variants[1]!, imageUrl: 'https://cdn/own-navy.jpg' },
          ],
        }),
      );
      const expected = new Map([
        [variants[0]!.sku, 'https://cdn/black.jpg'],
        [variants[1]!.sku, 'https://cdn/own-navy.jpg'],
      ]);
      const pickerBySku = (rows: Array<{ sku: string; imageUrl: string | null }>) =>
        new Map(rows.map((row) => [row.sku, row.imageUrl]));

      const detail = await purchasePickerProduct(created.id);
      expect(pickerBySku(detail!.variants)).toEqual(expected);
      // The picker LIST is collapsed rows only (summary, no variant images);
      // variant photo inheritance is asserted through the detail above.
      const listing = await listPurchasePickerProducts({ page: 1 });
      expect(listing.rows[0]).toMatchObject({ id: created.id, variantCount: detail!.variants.length });
      const flatItems = await searchStockItems('', null, 50);
      expect(pickerBySku(flatItems.filter((item) => item.productId === created.id))).toEqual(expected);
    });

    it('keeps legacy stock-item images as a last fallback across catalogue and pickers', async () => {
      const { category, colour, size, variants } = await build();
      const created = await createProduct(
        user,
        baseInput({
          categoryId: category.id,
          productType: 'VARIANT',
          attributeIds: [colour.id, size.id],
          variants,
        }),
      );
      const legacyImage = 'https://cdn/legacy-stock-item.jpg';
      await prisma.stockItem.updateMany({ where: { productId: created.id }, data: { imageUrl: legacyImage } });
      const savedVariants = await prisma.productVariant.findMany({
        where: { productId: created.id },
        select: { id: true, sku: true, attributes: { select: { attributeId: true, attributeValueId: true } } },
      });
      await updateProduct(user, {
        ...baseInput({ categoryId: category.id }),
        productId: created.id,
        expectedVersion: 0,
        productType: 'VARIANT',
        attributeIds: [colour.id, size.id],
        variants: savedVariants.map((variant) => ({
          id: variant.id,
          sku: variant.sku,
          label: null,
          attributeValueIds: Object.fromEntries(variant.attributes.map((row) => [row.attributeId, row.attributeValueId])),
          sellingPrice: '1200.00',
          cost: null,
          imageUrl: null,
          isActive: true,
        })),
      });
      const preservedImages = await prisma.stockItem.findMany({ where: { productId: created.id }, select: { imageUrl: true } });
      expect(preservedImages.every((item) => item.imageUrl === legacyImage)).toBe(true);

      const orderProduct = await orderPickerProduct(created.id);
      expect(orderProduct!.variants.every((variant) => variant.imageUrl === legacyImage)).toBe(true);

      const purchaseProduct = await purchasePickerProduct(created.id);
      expect(purchaseProduct!.variants.every((variant) => variant.imageUrl === legacyImage)).toBe(true);
      const purchaseListing = await listPurchasePickerProducts({ page: 1 });
      expect(purchaseListing.rows.find((row) => row.id === created.id)!.variantCount).toBe(purchaseProduct!.variants.length);

      const flatItems = await searchStockItems('', null, 50);
      expect(flatItems.filter((item) => item.productId === created.id).every((item) => item.imageUrl === legacyImage)).toBe(true);
    });

    it('applies one image to many variants without touching their other data', async () => {
      const { category, colour, size } = await build();
      // Four genuinely distinct combinations: 2 colours x 2 sizes.
      const variants = [0, 1, 2, 3].map((index) => ({
        sku: `${unique('V')}-${index}`,
        attributeValueIds: {
          [colour.id]: colour.values[Math.floor(index / 2)]!.id,
          [size.id]: size.values[index % 2]!.id,
        },
        sellingPrice: `${1000 + index * 100}.00`,
        cost: null,
        isActive: index !== 3,
      }));
      const created = await createProduct(
        user,
        baseInput({ categoryId: category.id, productType: 'VARIANT', attributeIds: [colour.id, size.id], variants }),
      );
      const rows = await prisma.productVariant.findMany({ where: { productId: created.id }, orderBy: { position: 'asc' }, select: { id: true, sku: true, sellingPrice: true, isActive: true } });

      // What the bulk action produces: the same payload, one shared imageUrl.
      const shared = 'https://cdn/bulk.jpg';
      await updateProduct(user, {
        ...baseInput({ categoryId: category.id }),
        productId: created.id,
        expectedVersion: 0,
        productType: 'VARIANT',
        attributeIds: [colour.id, size.id],
        variants: rows.map((row) => ({
          id: row.id,
          sku: row.sku,
          label: null,
          attributeValueIds: Object.fromEntries((variants.find((variant) => variant.sku === row.sku)?.attributeValueIds
            ? Object.entries(variants.find((variant) => variant.sku === row.sku)!.attributeValueIds)
            : [])),
          sellingPrice: (row.sellingPrice ?? '0').toString(),
          cost: null,
          imageUrl: shared,
          isActive: row.isActive,
        })),
      });

      const after = await prisma.productVariant.findMany({ where: { productId: created.id }, orderBy: { position: 'asc' }, select: { imageUrl: true, sellingPrice: true, isActive: true, sku: true } });
      // Every targeted variant has the image...
      expect(after.every((row) => row.imageUrl === shared)).toBe(true);
      // ...and nothing else moved.
      expect(after.map((row) => (row.sellingPrice ?? '0').toString())).toEqual(rows.map((row) => (row.sellingPrice ?? '0').toString()));
      expect(after.map((row) => row.isActive)).toEqual(rows.map((row) => row.isActive));
      expect(after.map((row) => row.sku)).toEqual(rows.map((row) => row.sku));
    });
  });

  it('falls back to a single Default variant when no attributes are chosen', async () => {
    const category = await createCategory(prisma);
    const { id } = await createProduct(
      user,
      baseInput({ categoryId: category.id, productType: 'VARIANT' }),
    );
    const product = await prisma.product.findUniqueOrThrow({
      where: { id },
      select: { stockItems: { select: { variantLabel: true } }, variants: { select: { label: true } } },
    });
    expect(product.variants).toHaveLength(1);
    expect(product.variants[0]?.label).toBe('Default');
    expect(product.stockItems).toHaveLength(1);
  });

  it('keeps stock identity when a product is edited (variants matched by id)', async () => {
    const category = await createCategory(prisma);
    const colour = await createAttribute(prisma, 'Colour', ['Black', 'Navy']);
    const { id } = await createProduct(
      user,
      baseInput({
        categoryId: category.id,
        productType: 'VARIANT',
        attributeIds: [colour.id],
        variants: [
          { sku: `${unique('V')}-BLK`, attributeValueIds: { [colour.id]: colour.values[0]!.id }, sellingPrice: '900.00', cost: '500.00', isActive: true },
          { sku: `${unique('V')}-NVY`, attributeValueIds: { [colour.id]: colour.values[1]!.id }, sellingPrice: '900.00', cost: '500.00', isActive: true },
        ],
      }),
    );
    const before = await prisma.product.findUniqueOrThrow({ where: { id }, select: { variants: true, stockItems: true } });
    const navy = before.variants.find((variant) => variant.label === 'Navy')!;
    const black = before.variants.find((variant) => variant.label === 'Black')!;
    // Give the black variant trade history so it must be deactivated, not deleted.
    const blackStock = before.stockItems.find((item) => item.variantId === black.id)!;
    const store = await prisma.store.create({ data: { name: 'History store', code: unique('HS') } });
    const movementReference = await createPurchaseMovementReference(prisma, {
      storeId: store.id,
      stockItemId: blackStock.id,
      quantity: 5,
      received: true,
    });
    await withTransaction(async (tx) => {
      await applyMovements(tx, [{
        stockItemId: blackStock.id,
        sourceBucket: 'NULL',
        destinationBucket: 'AVAILABLE',
        destinationStoreId: store.id,
        quantity: 5,
        type: 'PURCHASE_RECEIPT',
        referenceType: 'PURCHASE',
        referenceId: movementReference.purchaseId,
        referenceNumber: movementReference.purchaseCode,
        purchaseLineId: movementReference.purchaseLineId,
        receiptLineId: movementReference.receiptLineId!,
        reason: 'Trade history for the variant',
      }], { actorName: 'Test User', isSystem: true });
    });

    await updateProduct(user, {
      productId: id,
      expectedVersion: 0,
      title: 'Renamed',
      baseSku: before.variants[0]! ? (await prisma.product.findUniqueOrThrow({ where: { id }, select: { baseSku: true } })).baseSku : '',
      productType: 'VARIANT',
      categoryId: category.id,
      brandId: null,
      description: null,
      sellingPrice: '950.00',
      discountPrice: null,
      lowStockThreshold: null,
      isFeatured: false,
      primaryImage: null,
      images: [],
      seoTitle: null,
      seoDescription: null,
      attributeIds: [colour.id],
      variants: [
        {
          id: navy.id,
          sku: navy.sku,
          attributeValueIds: { [colour.id]: colour.values[1]!.id },
          sellingPrice: '990.00',
          cost: '520.00',
          isActive: true,
        },
      ],
    });

    const after = await prisma.product.findUniqueOrThrow({ where: { id }, select: { variants: true, stockItems: true } });
    const navyAfter = after.variants.find((variant) => variant.id === navy.id)!;
    expect(navyAfter.sku).toBe(navy.sku);
    expect(after.stockItems).toHaveLength(2); // deactivated variant keeps its stock item
    expect(after.variants.find((variant) => variant.id === black.id)?.isActive).toBe(false);
  });

  it('rejects duplicate SKUs across variants', async () => {
    const category = await createCategory(prisma);
    const colour = await createAttribute(prisma, 'Colour', ['Black', 'Navy']);
    const sku = unique('DUP').toUpperCase();
    await expect(
      createProduct(
        user,
        baseInput({
          categoryId: category.id,
          productType: 'VARIANT',
          attributeIds: [colour.id],
          variants: [
            { sku, attributeValueIds: { [colour.id]: colour.values[0]!.id }, sellingPrice: '1.00', cost: '1.00', isActive: true },
            { sku, attributeValueIds: { [colour.id]: colour.values[1]!.id }, sellingPrice: '1.00', cost: '1.00', isActive: true },
          ],
        }),
      ),
    ).rejects.toThrow(/already used/i);
  });

  it('prevents product type changes after creation', async () => {
    const category = await createCategory(prisma);
    const { id } = await createProduct(user, baseInput({ categoryId: category.id }));
    const product = await prisma.product.findUniqueOrThrow({ where: { id }, select: { baseSku: true } });
    await expect(
      updateProduct(user, {
        productId: id,
        expectedVersion: 0,
        title: 'Changed',
        baseSku: product.baseSku,
        productType: 'VARIANT',
        categoryId: category.id,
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
      }),
    ).rejects.toThrow(/cannot be changed/i);
  });
});

describe('current cost', () => {
  /*
   * Cost has one home: the sellable stock item. A regular product owns exactly
   * one; a variant product owns one per variant. It is edited in place, without
   * a movement and without touching any historical document.
   */
  it('lives on the stock item, is editable for a regular product, and writes no movement', async () => {
    const category = await createCategory(prisma);
    const { id } = await createProduct(user, baseInput({ categoryId: category.id, baseCost: '600.00' }));
    const item = await prisma.stockItem.findFirstOrThrow({ where: { productId: id } });
    expect(item.currentCost?.toString()).toBe('600');

    await setStockItemCost(user, { productId: id, stockItemId: item.id, cost: '650.50', reason: 'Supplier raised the price' });
    const after = await prisma.stockItem.findUniqueOrThrow({ where: { id: item.id }, select: { currentCost: true } });
    expect(after.currentCost?.toString()).toBe('650.5');
    expect(await prisma.inventoryMovement.count()).toBe(0);
  });

  it('is editable per variant and requires costs.edit', async () => {
    const category = await createCategory(prisma);
    const colour = await createAttribute(prisma, 'Colour', ['Black']);
    const { id } = await createProduct(user, baseInput({
      categoryId: category.id,
      productType: 'VARIANT',
      attributeIds: [colour.id],
      variants: [{ sku: unique('VC').toUpperCase(), label: null, attributeValueIds: { [colour.id]: colour.values[0]!.id }, sellingPrice: '1000.00', cost: '600.00', isActive: true }],
    }));
    const created = await prisma.stockItem.findFirstOrThrow({ where: { productId: id } });
    expect(created.currentCost?.toString()).toBe('600');

    await setStockItemCost(user, { productId: id, stockItemId: created.id, cost: '650.50', reason: 'New landed cost' });
    const after = await prisma.stockItem.findUniqueOrThrow({ where: { id: created.id }, select: { currentCost: true } });
    expect(after.currentCost?.toString()).toBe('650.5');

    const editor = await createUserContext(prisma, { permissions: ['products.view', 'products.content.edit'] });
    await expect(
      setStockItemCost(editor, { productId: id, stockItemId: created.id, cost: '1.00', reason: 'Trying without permission' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    // A cost edit is paperwork, not stock.
    expect(await prisma.inventoryMovement.count()).toBe(0);
  });

  it('rejects an optimistic-concurrency mismatch on edit', async () => {
    const category = await createCategory(prisma);
    const { id } = await createProduct(user, baseInput({ categoryId: category.id }));
    const product = await prisma.product.findUniqueOrThrow({ where: { id }, select: { baseSku: true } });
    await expect(
      updateProduct(otherUser as never, {
        productId: id,
        expectedVersion: 5,
        title: 'Stale',
        baseSku: product.baseSku,
        productType: 'REGULAR',
        categoryId: category.id,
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
      }),
    ).rejects.toThrow(/changed by another user/i);
  });
});

describe('focused pricing editors', () => {
  /*
   * The product form is not the only way prices change: the detail page has a
   * base-price dialog and a per-variant dialog. Both write through the same
   * projection, so a variant that inherits must move with the product and a
   * variant that overrides must not.
   */
  const build = async () => {
    const category = await createCategory(prisma);
    const colour = await createAttribute(prisma, 'Colour', ['Black', 'Navy']);
    const { id } = await createProduct(
      user,
      baseInput({
        categoryId: category.id,
        productType: 'VARIANT',
        sellingPrice: '1000.00',
        attributeIds: [colour.id],
        variants: [
          {
            sku: unique('FP-OWN').toUpperCase(),
            attributeValueIds: { [colour.id]: colour.values[0]!.id },
            sellingPrice: '1200.00',
            cost: null,
            isActive: true,
          },
          {
            sku: unique('FP-INHERIT').toUpperCase(),
            attributeValueIds: { [colour.id]: colour.values[1]!.id },
            sellingPrice: null,
            cost: null,
            isActive: true,
          },
        ],
      }),
    );
    const items = await prisma.stockItem.findMany({
      where: { productId: id },
      select: { id: true, sku: true, sellingPrice: true, discountPrice: true, variantId: true },
      orderBy: { sku: 'asc' },
    });
    return { id, items };
  };

  it('re-prices every inheriting variant when the product price changes', async () => {
    const { id, items } = await build();
    const own = items.find((item) => item.sku.startsWith('FP-OWN'))!;
    const inheriting = items.find((item) => item.sku.startsWith('FP-INHERIT'))!;

    await updateProductPricing(user, { productId: id, sellingPrice: '1500.00', discountPrice: '1300.00', reason: 'Season sale' });

    const after = await prisma.stockItem.findMany({
      where: { productId: id },
      select: { id: true, sellingPrice: true, discountPrice: true },
    });
    const byId = new Map(after.map((row) => [row.id, row]));
    // The override survives, and the inherited 1300 discount is not applied to it
    // because a discount must undercut the price it would land on.
    expect(byId.get(own.id)!.sellingPrice.toString()).toBe('1200');
    expect(byId.get(own.id)!.discountPrice).toBeNull();
    // The inheriting variant follows the product, discount included.
    expect(byId.get(inheriting.id)!.sellingPrice.toString()).toBe('1500');
    expect(byId.get(inheriting.id)!.discountPrice?.toString()).toBe('1300');
  });

  it('sets an override and clears it back to inheritance', async () => {
    const { id, items } = await build();
    const inheriting = items.find((item) => item.sku.startsWith('FP-INHERIT'))!;

    await updateVariantPricing(user, {
      productId: id,
      variantId: inheriting.variantId!,
      sellingPrice: '1400.00',
      discountPrice: null,
      discountDisabled: true,
      reason: 'This colour never goes on sale',
    });
    const overriding = await prisma.stockItem.findUniqueOrThrow({ where: { id: inheriting.id } });
    expect(overriding.sellingPrice.toString()).toBe('1400');
    expect(overriding.discountPrice).toBeNull();

    await updateVariantPricing(user, {
      productId: id,
      variantId: inheriting.variantId!,
      sellingPrice: null,
      discountPrice: null,
      discountDisabled: false,
      reason: 'Back to the product price',
    });
    const inherited = await prisma.stockItem.findUniqueOrThrow({ where: { id: inheriting.id } });
    expect(inherited.sellingPrice.toString()).toBe('1000');
    // The variant row keeps nulls, so "inherit" stays visible.
    const variant = await prisma.productVariant.findUniqueOrThrow({ where: { id: inheriting.variantId! } });
    expect(variant.sellingPrice).toBeNull();
    expect(variant.discountDisabled).toBe(false);
  });

  it('refuses a variant discount that does not undercut its own selling price', async () => {
    const { id, items } = await build();
    const own = items.find((item) => item.sku.startsWith('FP-OWN'))!;
    await expect(
      updateVariantPricing(user, {
        productId: id,
        variantId: own.variantId!,
        sellingPrice: '1200.00',
        discountPrice: '1200.00',
        discountDisabled: false,
        reason: 'Trying an equal discount',
      }),
    ).rejects.toThrow(/lower than the selling price/i);
    const unchanged = await prisma.stockItem.findUniqueOrThrow({ where: { id: own.id } });
    expect(unchanged.sellingPrice.toString()).toBe('1200');
    expect(unchanged.discountPrice).toBeNull();
  });
});
