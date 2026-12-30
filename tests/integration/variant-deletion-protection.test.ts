import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createStore, createUserContext, resetDatabase, stockIn, unique } from '../helpers/factories';
import { createProduct, getProductDetail, updateProduct } from '@/features/catalogue/server';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Variant deletion protection.
 *
 * A variant with ANY historical or inventory reference — order lines, purchase
 * lines, transfer lines, stock movements or a non-zero stock balance — can
 * never be physically deleted, and neither can its stock item. The server
 * enforces this (the UI only disables the remove action and explains why):
 * omitting such a variant from an update deactivates it instead, while a
 * never-traded variant with zero balances is still deleted exactly as before.
 * Deactivation remains available for every variant.
 */

let prisma: PrismaClient;
let admin: SessionUser & { name: string };
let categoryId: string;
let storeId: string;
let colour: Awaited<ReturnType<typeof createAttribute>>;

const baseInput = (overrides: Record<string, unknown> = {}) => ({
  title: unique('Protected variants'),
  baseSku: unique('PROT').toUpperCase(),
  productType: 'VARIANT' as const,
  categoryId,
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
  variants: [],
  ...overrides,
});

function variantInput(valueIndex: number, sku: string, overrides: Record<string, unknown> = {}) {
  return {
    sku,
    label: null,
    attributeValueIds: { [colour.id]: colour.values[valueIndex].id },
    sellingPrice: null,
    discountPrice: null,
    discountDisabled: false,
    lowStockThreshold: null,
    cost: null,
    imageUrl: null,
    isActive: true,
    ...overrides,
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
  categoryId = (await createCategory(prisma, unique('Shirts'))).id;
  storeId = (await createStore(prisma, unique('Store'))).id;
  colour = await createAttribute(prisma, 'Colour', ['Red', 'Blue', 'Green'], {});
});

async function makeTwoVariantProduct() {
  const redSku = unique('RED').toUpperCase();
  const blueSku = unique('BLUE').toUpperCase();
  const { id } = await createProduct(admin, baseInput({
    variants: [variantInput(0, redSku), variantInput(1, blueSku)],
  }) as never);
  const variants = await prisma.productVariant.findMany({ where: { productId: id }, include: { stockItem: true }, orderBy: { position: 'asc' } });
  return { productId: id, red: variants[0], blue: variants[1] };
}

/** Sends a full-form update whose payload omits the given variant id(s). */
async function updateOmitting(productId: string, omitVariantIds: string[]) {
  const product = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
  const remaining = await prisma.productVariant.findMany({
    where: { productId, id: { notIn: omitVariantIds } },
    include: { attributes: true },
    orderBy: { position: 'asc' },
  });
  await updateProduct(admin, {
    ...baseInput({ title: product.title, baseSku: product.baseSku }),
    productId,
    expectedVersion: product.version,
    variants: remaining.map((variant) => ({
      id: variant.id,
      sku: variant.sku,
      label: null,
      attributeValueIds: Object.fromEntries(variant.attributes.map((attribute) => [attribute.attributeId, attribute.attributeValueId])),
      sellingPrice: variant.sellingPrice?.toString() ?? null,
      discountPrice: variant.discountPrice?.toString() ?? null,
      discountDisabled: variant.discountDisabled,
      lowStockThreshold: variant.lowStockThreshold,
      cost: null,
      imageUrl: variant.imageUrl,
      isActive: variant.isActive,
    })),
  } as never);
}

describe('server-side protection', () => {
  it('a variant with stock history and a non-zero balance is deactivated, never deleted, when omitted from an update', async () => {
    const { productId, red, blue } = await makeTwoVariantProduct();
    // Red trades stock: purchase receipt movement + non-zero Available balance.
    await stockIn(prisma, { storeId, stockItemId: red.stockItem!.id, quantity: 12 });

    await updateOmitting(productId, [red.id]);

    const redAfter = await prisma.productVariant.findUnique({ where: { id: red.id }, include: { stockItem: true } });
    expect(redAfter).not.toBeNull();
    expect(redAfter!.isActive).toBe(false);
    expect(redAfter!.stockItem).not.toBeNull();
    expect(redAfter!.stockItem!.isActive).toBe(false);
    // History is untouched: the balance and movements still exist.
    expect(await prisma.inventoryMovement.count({ where: { stockItemId: red.stockItem!.id } })).toBeGreaterThan(0);
    expect(await prisma.inventoryBalance.count({ where: { stockItemId: red.stockItem!.id } })).toBeGreaterThan(0);
    // Blue (still in the payload) is untouched.
    const blueAfter = await prisma.productVariant.findUnique({ where: { id: blue.id } });
    expect(blueAfter!.isActive).toBe(true);
  });

  it('a variant with a non-zero balance but no movements is protected too', async () => {
    const { productId, red } = await makeTwoVariantProduct();
    await prisma.inventoryBalance.create({
      data: { stockItemId: red.stockItem!.id, storeId, bucket: 'AVAILABLE', quantity: 3 },
    });

    await updateOmitting(productId, [red.id]);

    const redAfter = await prisma.productVariant.findUnique({ where: { id: red.id }, include: { stockItem: true } });
    expect(redAfter).not.toBeNull();
    expect(redAfter!.isActive).toBe(false);
    expect(redAfter!.stockItem).not.toBeNull();
  });

  it('a never-traded variant with zero balances but an assigned barcode is hidden, not deleted', async () => {
    const { productId, red, blue } = await makeTwoVariantProduct();
    // Red trades so the product keeps at least one protected variant; Blue has
    // no history and no balances at all — but it does carry an auto-assigned
    // barcode, so removal hides it (id, barcode and stock item survive) and
    // frees nothing for reuse.
    await stockIn(prisma, { storeId, stockItemId: red.stockItem!.id, quantity: 5 });

    await updateOmitting(productId, [blue.id]);

    const hidden = await prisma.productVariant.findUnique({ where: { id: blue.id } });
    expect(hidden).not.toBeNull();
    expect(hidden!.hiddenAt).not.toBeNull();
    expect(hidden!.isActive).toBe(false);
    expect(hidden!.barcode).toBe(blue.barcode);
    // The stock item and its registry claim survive the hide.
    const stockItem = await prisma.stockItem.findUnique({ where: { id: blue.stockItem!.id } });
    expect(stockItem).not.toBeNull();
    expect(stockItem!.barcode).toBe(blue.barcode);
    expect(await prisma.barcodeRegistry.findUnique({ where: { barcode: blue.barcode! } })).not.toBeNull();
    // Red keeps existing untouched.
    expect(await prisma.productVariant.findUnique({ where: { id: red.id } })).not.toBeNull();
  });

  it('a never-traded variant with zero balances and no barcode is still physically deleted exactly as before', async () => {
    const { productId, red, blue } = await makeTwoVariantProduct();
    // Red trades so the product keeps at least one protected variant. Blue has
    // no history, no balances and (as legacy rows may) no barcode at all, so
    // the long-standing delete behaviour is preserved untouched.
    await stockIn(prisma, { storeId, stockItemId: red.stockItem!.id, quantity: 5 });
    await prisma.productVariant.update({ where: { id: blue.id }, data: { barcode: null } });
    await prisma.stockItem.update({ where: { id: blue.stockItem!.id }, data: { barcode: null } });
    await prisma.barcodeRegistry.deleteMany({ where: { barcode: blue.barcode! } });

    await updateOmitting(productId, [blue.id]);

    expect(await prisma.productVariant.findUnique({ where: { id: blue.id } })).toBeNull();
    expect(await prisma.stockItem.findUnique({ where: { id: blue.stockItem!.id } })).toBeNull();
    // Red keeps existing untouched.
    expect(await prisma.productVariant.findUnique({ where: { id: red.id } })).not.toBeNull();
  });

  it('keeps deactivation available for a protected variant through the normal update path', async () => {
    const { productId, red, blue } = await makeTwoVariantProduct();
    await stockIn(prisma, { storeId, stockItemId: red.stockItem!.id, quantity: 4 });

    const product = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
    await updateProduct(admin, {
      ...baseInput({ title: product.title, baseSku: product.baseSku }),
      productId,
      expectedVersion: product.version,
      variants: [
        {
          id: red.id,
          sku: red.sku,
          label: null,
          attributeValueIds: { [colour.id]: colour.values[0].id },
          sellingPrice: null,
          discountPrice: null,
          discountDisabled: false,
          lowStockThreshold: null,
          cost: null,
          imageUrl: null,
          // Deactivation, with the variant still in the payload.
          isActive: false,
        },
        {
          id: blue.id,
          sku: blue.sku,
          label: null,
          attributeValueIds: { [colour.id]: colour.values[1].id },
          sellingPrice: null,
          discountPrice: null,
          discountDisabled: false,
          lowStockThreshold: null,
          cost: null,
          imageUrl: null,
          isActive: true,
        },
      ],
    } as never);

    const redAfter = await prisma.productVariant.findUnique({ where: { id: red.id }, include: { stockItem: true } });
    expect(redAfter!.isActive).toBe(false);
    expect(redAfter!.stockItem!.isActive).toBe(false);
    expect(await prisma.inventoryBalance.count({ where: { stockItemId: red.stockItem!.id } })).toBeGreaterThan(0);
  });
});

describe('protection read model (drives the disabled remove action in the UI)', () => {
  it('reports protection with concise reasons for referenced variants only', async () => {
    const { productId, red, blue } = await makeTwoVariantProduct();
    await stockIn(prisma, { storeId, stockItemId: red.stockItem!.id, quantity: 9 });

    const detail = await getProductDetail(productId, admin);
    expect(detail.variantProtection[red.id]?.protected).toBe(true);
    expect(detail.variantProtection[red.id]?.reasons).toContain('stock movements');
    expect(detail.variantProtection[red.id]?.reasons).toContain('stock on hand');
    expect(detail.variantProtection[blue.id]).toBeUndefined();
  });

  it('reports purchase-line references as protection reasons', async () => {
    const { productId, red } = await makeTwoVariantProduct();
    // A purchase line reference with no receipt (ordered but not received).
    const { createPurchaseMovementReference } = await import('../helpers/factories');
    await createPurchaseMovementReference(prisma, { storeId, stockItemId: red.stockItem!.id, quantity: 2, received: false });

    const detail = await getProductDetail(productId, admin);
    expect(detail.variantProtection[red.id]?.protected).toBe(true);
    expect(detail.variantProtection[red.id]?.reasons).toContain('purchase history');
  });
});
