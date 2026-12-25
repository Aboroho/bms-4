import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { orderPickerProduct } from '@/features/orders/server';
import type { CreateProductInput } from '@/features/catalogue/shared';

/**
 * The order product picker must expose the image attached to each
 * product-specific attribute value.
 *
 * The picker query already read the product's attribute-value image records,
 * but the client-facing value shape dropped the URL, so the picker had nothing
 * to draw a swatch from and inferred one from a variant instead. These tests
 * pin the corrected mapping: a value reports its own attached image, a value
 * without one reports null, an attribute that does not support images never
 * reports one, and the variant image chain itself is unchanged.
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
 * A Colour x Size product. Colour opts into images unless told otherwise; Size
 * never supports them. Only the Black value may be given an attached image.
 */
async function buildVariantProduct(options: { blackImage?: string; colourSupportsImages?: boolean } = {}) {
  const category = await createCategory(prisma);
  const colour = await createAttribute(prisma, 'Colour', ['Black', 'Navy'], {
    supportsImages: options.colourSupportsImages ?? true,
  });
  const size = await createAttribute(prisma, 'Size', ['40', '41']);
  const { id } = await createProduct(
    user,
    baseInput({
      categoryId: category.id,
      productType: 'VARIANT',
      primaryImage: 'https://cdn/product.jpg',
      attributeIds: [colour.id, size.id],
      attributeImages: options.blackImage
        ? [{ attributeId: colour.id, attributeValueId: colour.values[0]!.id, imageUrl: options.blackImage }]
        : [],
      variants: [
        {
          sku: `${unique('V')}-BLK-40`,
          attributeValueIds: { [colour.id]: colour.values[0]!.id, [size.id]: size.values[0]!.id },
          sellingPrice: '1200.00',
          cost: '700.00',
          isActive: true,
          imageUrl: 'https://cdn/variant-black-40.jpg',
        },
        {
          sku: `${unique('V')}-NVY-41`,
          attributeValueIds: { [colour.id]: colour.values[1]!.id, [size.id]: size.values[1]!.id },
          sellingPrice: '1200.00',
          cost: '700.00',
          isActive: true,
          imageUrl: null,
        },
      ],
    }),
  );
  return { id, colour, size };
}

const valueNamed = (
  axis: { name: string; values: Array<{ id: string; value: string; imageUrl: string | null }> } | undefined,
  value: string,
) => axis?.values.find((entry) => entry.value === value);

describe('order picker attribute value images', () => {
  it('exposes the image attached to each product-specific attribute value, and null where none is attached', async () => {
    const { id } = await buildVariantProduct({ blackImage: 'https://cdn/attr-black.jpg' });
    const picked = await orderPickerProduct(id);
    expect(picked).not.toBeNull();

    const colourAxis = picked!.axes.find((axis) => axis.name.startsWith('Colour'));
    const sizeAxis = picked!.axes.find((axis) => axis.name.startsWith('Size'));
    expect(colourAxis).toBeDefined();
    expect(sizeAxis).toBeDefined();

    // Black carries its own attached image.
    expect(valueNamed(colourAxis, 'Black')!.imageUrl).toBe('https://cdn/attr-black.jpg');
    // Navy has no image of its own — it must NOT borrow one from a variant, and
    // it must NOT inherit Black's.
    expect(valueNamed(colourAxis, 'Navy')!.imageUrl).toBeNull();
    // Size never supports images, so neither of its values reports one.
    expect(valueNamed(sizeAxis, '40')!.imageUrl).toBeNull();
    expect(valueNamed(sizeAxis, '41')!.imageUrl).toBeNull();

    // The same is true of the product-specific `attributes` list the mobile
    // card renders its descriptive values from.
    const colourAttribute = picked!.attributes.find((axis) => axis.name.startsWith('Colour'));
    expect(valueNamed(colourAttribute, 'Black')!.imageUrl).toBe('https://cdn/attr-black.jpg');
    expect(valueNamed(colourAttribute, 'Navy')!.imageUrl).toBeNull();
  });

  it('never reports an attribute value image for an attribute that does not support images', async () => {
    // The same attachment is supplied, but Colour does not support images here.
    const { id, colour } = await buildVariantProduct({ blackImage: 'https://cdn/attr-black.jpg', colourSupportsImages: false });
    // Product creation stores what it is given — that behaviour is unchanged —
    // so the record really is there, and the picker still must not report it.
    const stored = await prisma.productAttributeValue.findFirst({
      where: { attributeValueId: colour.values[0]!.id, productAttribute: { productId: id } },
      select: { imageUrl: true },
    });
    expect(stored?.imageUrl).toBe('https://cdn/attr-black.jpg');

    const picked = await orderPickerProduct(id);
    for (const axis of [...picked!.axes, ...picked!.attributes]) {
      for (const value of axis.values) expect(value.imageUrl).toBeNull();
    }
    // The variant image chain drops the same attribute, exactly as before.
    const navy = picked!.variants.find((variant) => variant.sku.endsWith('NVY-41'))!;
    expect(navy.imageUrl).toBe('https://cdn/product.jpg');
  });

  it('does not change the effective variant image inheritance', async () => {
    const { id } = await buildVariantProduct({ blackImage: 'https://cdn/attr-black.jpg' });
    const picked = await orderPickerProduct(id);

    // The Black/40 variant has its own photo, so it wins.
    const black = picked!.variants.find((variant) => variant.sku.endsWith('BLK-40'))!;
    expect(black.imageUrl).toBe('https://cdn/variant-black-40.jpg');
    // The Navy/41 variant has no photo of its own and no attribute image, so it
    // still falls back to the product's primary image — exactly as before.
    const navy = picked!.variants.find((variant) => variant.sku.endsWith('NVY-41'))!;
    expect(navy.imageUrl).toBe('https://cdn/product.jpg');
    // The product image itself is untouched.
    expect(picked!.imageUrl).toBe('https://cdn/product.jpg');
  });

  it('keeps attribute values that carry no image rendering no swatch at all', async () => {
    const { id } = await buildVariantProduct();
    const picked = await orderPickerProduct(id);
    // No attribute images were attached at all, so every value reports null —
    // including Black, whose variant has a photo of its own.
    for (const axis of picked!.axes) {
      for (const value of axis.values) expect(value.imageUrl).toBeNull();
    }
  });
});
