import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createUserContext, resetDatabase, unique } from '../helpers/factories';
import {
  createProduct,
  getProductDetail,
  updateProduct,
  updateProductStockPolicy,
} from '@/features/catalogue/server';
import { effectiveLowStockThreshold } from '@/features/catalogue/domain/stock-policy';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Stock alert: the product default low-stock threshold plus per-variant
 * overrides, end to end through the commands. The behaviour is preserved
 * unchanged by the catalogue rework (the product-level replenishment and
 * shipping fields were removed; the thresholds were not):
 *
 *  - the product default applies to every variant without an override;
 *  - a variant override wins over the default and survives default changes;
 *  - clearing the override restores inheritance;
 *  - neither set means no warning.
 */

let prisma: PrismaClient;
let admin: SessionUser & { name: string };
let categoryId: string;
let colour: Awaited<ReturnType<typeof createAttribute>>;

const baseInput = (overrides: Record<string, unknown> = {}) => ({
  title: unique('Threshold product'),
  baseSku: unique('THR').toUpperCase(),
  productType: 'VARIANT' as const,
  categoryId,
  brandId: null,
  description: null,
  sellingPrice: '700.00',
  discountPrice: null,
  lowStockThreshold: 10,
  isFeatured: false,
  primaryImage: null,
  images: [],
  seoTitle: null,
  seoDescription: null,
  attributeIds: [colour.id],
  variants: [],
  ...overrides,
});

function variantInput(valueIndex: number, sku: string, lowStockThreshold: number | null) {
  return {
    sku,
    label: null,
    attributeValueIds: { [colour.id]: colour.values[valueIndex].id },
    sellingPrice: null,
    discountPrice: null,
    discountDisabled: false,
    lowStockThreshold,
    cost: null,
    imageUrl: null,
    isActive: true,
  };
}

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
  colour = await createAttribute(prisma, 'Colour', ['Red', 'Blue'], {});
});

describe('stock alert threshold inheritance', () => {
  it('stores the product default and per-variant overrides, and resolves the effective value per variant', async () => {
    const { id } = await createProduct(admin, baseInput({
      variants: [
        variantInput(0, 'THR-RED', 3), // explicit override
        variantInput(1, 'THR-BLUE', null), // inherits the product default
      ],
    }) as never);

    const detail = await getProductDetail(id, admin);
    expect(detail.lowStockThreshold).toBe(10);
    const [red, blue] = detail.variants;
    expect(red.lowStockThreshold).toBe(3);
    expect(blue.lowStockThreshold).toBeNull();
    // The stock item of an overriding variant carries its override; the
    // inheriting variant's item carries the product default.
    const redItem = detail.stockItems.find((item) => item.variantId === red.id);
    const blueItem = detail.stockItems.find((item) => item.variantId === blue.id);
    expect(redItem?.lowStockThreshold).toBe(3);
    expect(blueItem?.lowStockThreshold).toBe(10);
    // Domain resolution agrees with what inventory views read.
    expect(effectiveLowStockThreshold(detail.lowStockThreshold, red.lowStockThreshold)).toBe(3);
    expect(effectiveLowStockThreshold(detail.lowStockThreshold, blue.lowStockThreshold)).toBe(10);
  });

  it('changing the product default never overwrites a variant override; clearing the override restores inheritance', async () => {
    const { id } = await createProduct(admin, baseInput({
      variants: [variantInput(0, 'THR-RED', 3), variantInput(1, 'THR-BLUE', null)],
    }) as never);
    const variants = await prisma.productVariant.findMany({ where: { productId: id }, orderBy: { position: 'asc' } });
    const [red, blue] = variants;

    // Raise the product default: the override stays, the inheritor follows.
    await updateProductStockPolicy(admin, { productId: id, lowStockThreshold: 25 });
    let detail = await getProductDetail(id, admin);
    expect(detail.lowStockThreshold).toBe(25);
    expect(detail.variants.find((variant) => variant.id === red.id)?.lowStockThreshold).toBe(3);
    expect(detail.variants.find((variant) => variant.id === blue.id)?.lowStockThreshold).toBeNull();
    expect(effectiveLowStockThreshold(detail.lowStockThreshold, 3)).toBe(3);
    expect(effectiveLowStockThreshold(detail.lowStockThreshold, null)).toBe(25);

    // Clear the override through the variant-threshold payload: inheritance returns.
    await updateProductStockPolicy(admin, {
      productId: id,
      variantThresholds: [{ variantId: red.id, lowStockThreshold: null }],
    });
    detail = await getProductDetail(id, admin);
    expect(detail.variants.find((variant) => variant.id === red.id)?.lowStockThreshold).toBeNull();
    expect(effectiveLowStockThreshold(detail.lowStockThreshold, null)).toBe(25);
  });

  it('a full-form product edit preserves per-variant thresholds exactly as before', async () => {
    const { id } = await createProduct(admin, baseInput({
      variants: [variantInput(0, 'THR-RED', 3), variantInput(1, 'THR-BLUE', null)],
    }) as never);
    const product = await prisma.product.findUniqueOrThrow({ where: { id } });
    const variants = await prisma.productVariant.findMany({
      where: { productId: id },
      include: { attributes: true },
      orderBy: { position: 'asc' },
    });

    await updateProduct(admin, {
      ...baseInput({ title: product.title, baseSku: product.baseSku, lowStockThreshold: 15 }),
      productId: id,
      expectedVersion: product.version,
      variants: variants.map((variant) => ({
        id: variant.id,
        sku: variant.sku,
        label: null,
        attributeValueIds: Object.fromEntries(variant.attributes.map((attribute) => [attribute.attributeId, attribute.attributeValueId])),
        sellingPrice: null,
        discountPrice: null,
        discountDisabled: false,
        lowStockThreshold: variant.lowStockThreshold,
        cost: null,
        imageUrl: null,
        isActive: true,
      })),
    } as never);

    const detail = await getProductDetail(id, admin);
    expect(detail.lowStockThreshold).toBe(15);
    expect(detail.variants.find((variant) => variant.sku === 'THR-RED')?.lowStockThreshold).toBe(3);
    expect(detail.variants.find((variant) => variant.sku === 'THR-BLUE')?.lowStockThreshold).toBeNull();
  });

  it('neither product default nor variant override means no warning', async () => {
    const { id } = await createProduct(admin, baseInput({
      lowStockThreshold: null,
      variants: [variantInput(0, 'THR-RED', null)],
    }) as never);
    const detail = await getProductDetail(id, admin);
    expect(effectiveLowStockThreshold(detail.lowStockThreshold, detail.variants[0].lowStockThreshold)).toBeNull();
  });
});
