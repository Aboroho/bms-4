import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct, getProductDetail, setPurchaseCost, updateProduct } from '@/features/catalogue/service';
import type { CreateProductInput } from '@/features/catalogue/schemas';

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
  user = await createUserContext(prisma, { isAdministrator: true });
  otherUser = await createUserContext(prisma, { permissions: ['products.create'] });
});

function baseInput(overrides: Partial<CreateProductInput> & { categoryId: string }): CreateProductInput {
  return {
    title: unique('Product'),
    baseSku: unique('SKU').toUpperCase(),
    productType: 'REGULAR',
    categoryId: overrides.categoryId,
    brandId: null,
    description: null,
    sellingPrice: '1000.00',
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
    ...overrides,
  };
}

describe('regular products', () => {
  it('creates exactly one stock item with no variant and records initial cost history', async () => {
    const category = await createCategory(prisma);
    const input = baseInput({ categoryId: category.id });
    const { id } = await createProduct(user, input);

    const product = await prisma.product.findUniqueOrThrow({
      where: { id },
      select: { stockItems: true, variants: true, costHistory: true },
    });
    expect(product.stockItems).toHaveLength(1);
    expect(product.stockItems[0]?.sku).toBe(input.baseSku);
    expect(product.stockItems[0]?.variantId).toBeNull();
    expect(product.variants).toHaveLength(0);
    expect(product.costHistory).toHaveLength(1);
    expect(product.costHistory[0]?.source).toBe('INITIAL');
  });

  it('rejects a second product reusing the same base SKU', async () => {
    const category = await createCategory(prisma);
    const input = baseInput({ categoryId: category.id });
    await createProduct(user, input);
    await expect(createProduct(user, baseInput({ categoryId: category.id, baseSku: input.baseSku }))).rejects.toThrow(/already used/i);
  });

  it('hides cost from actors without costs.view and refuses cost writes', async () => {
    const category = await createCategory(prisma);
    const noCost = await createUserContext(prisma, { permissions: ['products.view', 'products.create'] });
    const { id } = await createProduct(user, baseInput({ categoryId: category.id }));
    const detail = await getProductDetail(id, noCost);
    expect(detail.purchaseCost).toBeNull();
    expect(detail.costHistory).toHaveLength(0);
    await expect(setPurchaseCost(noCost, { productId: id, cost: '10.00', reason: 'should fail' })).rejects.toThrow(/permission/i);
  });
});

describe('variant products', () => {
  it('creates one stock item per generated variant', async () => {
    const category = await createCategory(prisma);
    const colour = await createAttribute(prisma, 'Colour', ['Black', 'Navy']);
    const size = await createAttribute(prisma, 'Size', ['40', '41']);
    const variants = [
      { key: 'a', sku: `${unique('V')}-BLK-40`, attributeValueIds: { [colour.id]: colour.values[0]!.id, [size.id]: size.values[0]!.id }, sellingPrice: '1200.00', purchaseCost: '700.00', isActive: true },
      { key: 'b', sku: `${unique('V')}-BLK-41`, attributeValueIds: { [colour.id]: colour.values[0]!.id, [size.id]: size.values[1]!.id }, sellingPrice: '1200.00', purchaseCost: '700.00', isActive: true },
      { key: 'c', sku: `${unique('V')}-NVY-40`, attributeValueIds: { [colour.id]: colour.values[1]!.id, [size.id]: size.values[0]!.id }, sellingPrice: '1200.00', purchaseCost: '700.00', isActive: true },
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
          { key: 'a', sku: `${unique('V')}-BLK`, attributeValueIds: { [colour.id]: colour.values[0]!.id }, sellingPrice: '900.00', purchaseCost: '500.00', isActive: true },
          { key: 'b', sku: `${unique('V')}-NVY`, attributeValueIds: { [colour.id]: colour.values[1]!.id }, sellingPrice: '900.00', purchaseCost: '500.00', isActive: true },
        ],
      }),
    );
    const before = await prisma.product.findUniqueOrThrow({ where: { id }, select: { variants: true, stockItems: true } });
    const navy = before.variants.find((variant) => variant.label === 'Navy')!;
    const black = before.variants.find((variant) => variant.label === 'Black')!;
    // Give the black variant trade history so it must be deactivated, not deleted.
    const blackStock = before.stockItems.find((item) => item.variantId === black.id)!;
    const store = await prisma.store.create({ data: { name: 'History store', code: unique('HS') } });
    await prisma.inventoryMovement.create({
      data: {
        stockItemId: blackStock.id,
        storeId: store.id,
        quantity: 5,
        balanceAfter: 5,
        movementType: 'PURCHASE_RECEIPT',
      },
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
      purchaseCost: '500.00',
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
          purchaseCost: '520.00',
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
            { key: 'a', sku, attributeValueIds: { [colour.id]: colour.values[0]!.id }, sellingPrice: '1.00', purchaseCost: '1.00', isActive: true },
            { key: 'b', sku, attributeValueIds: { [colour.id]: colour.values[1]!.id }, sellingPrice: '1.00', purchaseCost: '1.00', isActive: true },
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
        purchaseCost: null,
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

describe('manual purchase cost', () => {
  it('appends immutable history and never touches stock balances', async () => {
    const category = await createCategory(prisma);
    const { id } = await createProduct(user, baseInput({ categoryId: category.id, purchaseCost: '600.00' }));
    await setPurchaseCost(user, { productId: id, cost: '650.50', reason: 'Supplier raised prices' });
    const history = await prisma.purchaseCostHistory.findMany({ where: { productId: id }, orderBy: { changedAt: 'asc' } });
    expect(history).toHaveLength(2);
    expect(history[1]?.previousCost?.toString()).toBe('600');
    expect(history[1]?.newCost?.toString()).toBe('650.5');
    const product = await prisma.product.findUniqueOrThrow({ where: { id }, select: { purchaseCost: true } });
    expect(product.purchaseCost?.toString()).toBe('650.5');
    // Cost changes never create inventory movements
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
        purchaseCost: null,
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
