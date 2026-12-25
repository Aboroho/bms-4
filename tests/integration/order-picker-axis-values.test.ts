import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { orderPickerProduct } from '@/features/orders/server';
import type { CreateProductInput } from '@/features/catalogue/shared';

/**
 * Which attribute values the order picker is allowed to offer.
 *
 * The axes were built from every active value of the attribute's GLOBAL
 * definition, so a product whose real variants are only Black and Red still
 * offered Blue and Orange simply because those exist in the shared attribute
 * list. Choosing one led nowhere. The filter belongs in this read model, not in
 * CSS, so a value that no active, sellable variant uses is never sent to the
 * client at all.
 */

let prisma: PrismaClient;
let user: Awaited<ReturnType<typeof createUserContext>>;

beforeAll(async () => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  user = await createUserContext(prisma, { isSuperAdmin: true });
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

/**
 * Colour is a shared attribute with four active values, but this product's real
 * variants use only Black and Red. Blue and Orange exist in the global definition
 * and must not be offered. Three variants are built so that retiring one still
 * leaves a product whose variants genuinely vary — with a single variant the
 * picker resolves directly to it and reports no axes at all, which is existing
 * behaviour and is covered below.
 */
async function buildProduct() {
  const category = await createCategory(prisma);
  const colour = await createAttribute(prisma, 'Colour', ['Black', 'Red', 'Blue', 'Orange']);
  const size = await createAttribute(prisma, 'Size', ['M', 'L']);
  const { id } = await createProduct(
    user,
    baseInput({
      categoryId: category.id,
      productType: 'VARIANT',
      primaryImage: 'https://cdn/product.jpg',
      attributeIds: [colour.id, size.id],
      attributeImages: [],
      variants: [
        {
          sku: `${unique('V')}-BLK-M`,
          attributeValueIds: { [colour.id]: colour.values[0]!.id, [size.id]: size.values[0]!.id },
          sellingPrice: '1200.00',
          cost: '700.00',
          isActive: true,
          imageUrl: null,
        },
        {
          sku: `${unique('V')}-BLK-L`,
          attributeValueIds: { [colour.id]: colour.values[0]!.id, [size.id]: size.values[1]!.id },
          sellingPrice: '1250.00',
          cost: '700.00',
          isActive: true,
          imageUrl: null,
        },
        {
          sku: `${unique('V')}-RED-L`,
          attributeValueIds: { [colour.id]: colour.values[1]!.id, [size.id]: size.values[1]!.id },
          sellingPrice: '1300.00',
          cost: '700.00',
          isActive: true,
          imageUrl: null,
        },
      ],
    }),
  );
  return { id, colour, size };
}

describe('order picker attribute values', () => {
  it('offers only the values this product’s active sellable variants actually use', async () => {
    const { id } = await buildProduct();
    const picked = await orderPickerProduct(id);
    expect(picked).not.toBeNull();

    const colourAxis = picked!.axes.find((axis) => axis.name.startsWith('Colour'))!;
    const sizeAxis = picked!.axes.find((axis) => axis.name.startsWith('Size'))!;

    expect(colourAxis.values.map((value) => value.value)).toEqual(['Black', 'Red']);
    expect(sizeAxis.values.map((value) => value.value)).toEqual(['M', 'L']);
    // The values that exist in the shared attribute but in no variant are gone
    // from the payload entirely — not merely hidden.
    for (const value of colourAxis.values) {
      expect(['Black', 'Red']).toContain(value.value);
    }
    expect(picked!.axes.flatMap((axis) => axis.values.map((value) => value.value))).not.toContain('Blue');
    expect(picked!.axes.flatMap((axis) => axis.values.map((value) => value.value))).not.toContain('Orange');
  });

  it('drops a value once the only variant using it is deactivated', async () => {
    const { id, colour } = await buildProduct();
    const before = await orderPickerProduct(id);
    expect(before!.axes.find((axis) => axis.name.startsWith('Colour'))!.values.map((v) => v.value)).toEqual(['Black', 'Red']);
    expect(before!.axes.find((axis) => axis.name.startsWith('Size'))!.values.map((v) => v.value)).toEqual(['M', 'L']);

    // Retire the only Red variant. Red now belongs to no active variant.
    const redVariant = await prisma.productVariant.findFirstOrThrow({
      where: { productId: id, attributes: { some: { attributeValueId: colour.values[1]!.id } } },
      select: { id: true },
    });
    await prisma.productVariant.update({ where: { id: redVariant.id }, data: { isActive: false } });

    const after = await orderPickerProduct(id);
    const colourAxis = after!.axes.find((axis) => axis.name.startsWith('Colour'))!;
    // Red is gone from the payload, not merely disabled.
    expect(colourAxis.values.map((value) => value.value)).toEqual(['Black']);
    // Two Black variants remain, so Size still genuinely varies and is unchanged.
    const sizeAxis = after!.axes.find((axis) => axis.name.startsWith('Size'))!;
    expect(sizeAxis.values.map((value) => value.value)).toEqual(['M', 'L']);
    expect(after!.variants).toHaveLength(2);
  });

  it('reports no axes at all when only one sellable variant remains', async () => {
    const { id, colour } = await buildProduct();
    // Retire both Red and one Black: a single variant is left, which the picker
    // resolves directly. This existing behaviour is unchanged by the filter.
    const redVariant = await prisma.productVariant.findFirstOrThrow({
      where: { productId: id, attributes: { some: { attributeValueId: colour.values[1]!.id } } },
      select: { id: true },
    });
    const blackLarge = await prisma.productVariant.findFirstOrThrow({
      where: { productId: id, attributes: { some: { attributeValueId: colour.values[0]!.id } }, sku: { contains: 'BLK-L' } },
      select: { id: true },
    });
    await prisma.productVariant.updateMany({ where: { id: { in: [redVariant.id, blackLarge.id] } }, data: { isActive: false } });

    const picked = await orderPickerProduct(id);
    expect(picked!.variants).toHaveLength(1);
    expect(picked!.axes).toEqual([]);
  });

  it('does not offer a value whose variant has no active stock item to sell from', async () => {
    const { id, colour } = await buildProduct();
    const redVariant = await prisma.productVariant.findFirstOrThrow({
      where: { productId: id, attributes: { some: { attributeValueId: colour.values[1]!.id } } },
      select: { id: true },
    });
    // Deactivating the stock item leaves the variant present but unsellable.
    await prisma.stockItem.updateMany({ where: { variantId: redVariant.id }, data: { isActive: false } });

    const picked = await orderPickerProduct(id);
    const colourAxis = picked!.axes.find((axis) => axis.name.startsWith('Colour'))!;
    expect(colourAxis.values.map((value) => value.value)).toEqual(['Black']);
  });

  it('drops an axis entirely when no value of it remains sellable', async () => {
    const { id } = await buildProduct();
    await prisma.stockItem.updateMany({ where: { productId: id }, data: { isActive: false } });

    const picked = await orderPickerProduct(id);
    // Nothing is sellable, so there is nothing to choose: the axes are empty
    // rather than rendered as a row of dead options.
    expect(picked!.axes).toEqual([]);
  });
});
