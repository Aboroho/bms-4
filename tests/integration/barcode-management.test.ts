import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct, updateProduct } from '@/features/catalogue/server';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Barcode management, end to end.
 *
 * A manual barcode is validated server-side (13 digits, EAN-13 check digit),
 * must stay unique across ALL sellable items (variants and standalone stock
 * items — the registry is the race-safe authority), can be replaced on edit
 * (variant and its stock item always move together, in one transaction), and
 * a hidden barcode-bearing combination is never recreated by a forged payload.
 */

let prisma: PrismaClient;
let admin: SessionUser & { name: string };
let categoryId: string;
let colour: Awaited<ReturnType<typeof createAttribute>>;

/** A valid EAN-13 under the internal "200" prefix (payload + check digit 8). */
const VALID_BARCODE = '2000000000008';
/** The next code the sequence would mint is reserved here to force collisions. */
const SEQUENCE_FIRST = '2000000000008';

const regularInput = (overrides: Record<string, unknown> = {}) => ({
  title: unique('Barcode regular'),
  baseSku: unique('REG').toUpperCase(),
  productType: 'REGULAR' as const,
  categoryId,
  brandId: null,
  description: null,
  sellingPrice: '500.00',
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

const variantInput = (valueIndex: number, sku: string, overrides: Record<string, unknown> = {}) => ({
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
});

const variantProductInput = (overrides: Record<string, unknown> = {}) => ({
  title: unique('Barcode variant'),
  baseSku: unique('VAR').toUpperCase(),
  productType: 'VARIANT' as const,
  categoryId,
  brandId: null,
  description: null,
  sellingPrice: '500.00',
  discountPrice: null,
  lowStockThreshold: null,
  isFeatured: false,
  primaryImage: null,
  images: [],
  seoTitle: null,
  seoDescription: null,
  attributeIds: [colour.id],
  variants: [variantInput(0, unique('A').toUpperCase())],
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
  categoryId = (await createCategory(prisma, unique('Items'))).id;
  colour = await createAttribute(prisma, 'Colour', ['Red', 'Blue', 'Green'], {});
});

describe('manual barcode acceptance', () => {
  it('stores a valid manual barcode on a REGULAR product and its stock item as strings', async () => {
    const { id } = await createProduct(admin, regularInput({ barcode: VALID_BARCODE }) as never);
    const item = await prisma.stockItem.findFirst({ where: { productId: id } });
    expect(item?.barcode).toBe(VALID_BARCODE);
    expect(typeof item?.barcode).toBe('string');
    // The registry holds the claim under the sellable identity.
    expect(await prisma.barcodeRegistry.findUnique({ where: { barcode: VALID_BARCODE } })).toMatchObject({ stockItemId: item!.id });
  });

  it('rejects a bad check digit and a wrong length before anything is created', async () => {
    await expect(
      createProduct(admin, regularInput({ barcode: '2000000000009' }) as never),
    ).rejects.toThrow(/check digit/);
    await expect(
      createProduct(admin, regularInput({ barcode: '20000000000' }) as never),
    ).rejects.toThrow(/13 numeric digits/);
    // Nothing leaked into the tables.
    expect(await prisma.product.count()).toBe(0);
    expect(await prisma.barcodeRegistry.count()).toBe(0);
  });

  it('rejects a manual barcode that duplicates another product\u2019s stock item across tables', async () => {
    await createProduct(admin, regularInput({ barcode: VALID_BARCODE }) as never);
    // A VARIANT product submitting the same code loses, even though the owner
    // is a different product's standalone stock item.
    await expect(
      createProduct(admin, variantProductInput({ variants: [variantInput(0, unique('B').toUpperCase(), { barcode: VALID_BARCODE })] }) as never),
    ).rejects.toThrow(/already/);
    expect(await prisma.product.count()).toBe(1);
  });

  it('auto-generates distinct codes when barcodes are omitted', async () => {
    const first = await createProduct(admin, regularInput({}) as never);
    const second = await createProduct(admin, regularInput({}) as never);
    const firstBarcode = (await prisma.stockItem.findFirst({ where: { productId: first.id } }))!.barcode;
    const secondBarcode = (await prisma.stockItem.findFirst({ where: { productId: second.id } }))!.barcode;
    expect(firstBarcode).toMatch(/^200\d{10}$/);
    expect(secondBarcode).toMatch(/^200\d{10}$/);
    expect(firstBarcode).not.toBe(secondBarcode);
  });

  it('a manual barcode racing the auto-sequence resolves without ever double-assigning', async () => {
    // Pre-claim the code the sequence will hand out next, via a REGULAR product.
    await createProduct(admin, regularInput({ barcode: SEQUENCE_FIRST }) as never);
    // The next AUTO allocation must skip it instead of colliding.
    const created = await createProduct(admin, regularInput({}) as never);
    const barcode = (await prisma.stockItem.findFirst({ where: { productId: created.id } }))!.barcode!;
    expect(barcode).not.toBe(SEQUENCE_FIRST);
    const claims = await prisma.barcodeRegistry.findMany();
    expect(new Set(claims.map((claim) => claim.barcode)).size).toBe(claims.length);
  });
});

describe('editing barcodes', () => {
  it('replaces a REGULAR product barcode across variant-stock identity in one transaction', async () => {
    const { id } = await createProduct(admin, regularInput({ barcode: VALID_BARCODE }) as never);
    const item = await prisma.stockItem.findFirstOrThrow({ where: { productId: id } });
    const product = await prisma.product.findUniqueOrThrow({ where: { id } });

    const nextBarcode = '2000000000015'; // valid check digit
    await updateProduct(admin, {
      ...regularInput({ barcode: nextBarcode }),
      productId: id,
      expectedVersion: product.version,
    } as never);

    const after = await prisma.stockItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(after.barcode).toBe(nextBarcode);
    // The registry moved to the same identity; the old code is gone entirely.
    expect(await prisma.barcodeRegistry.findUnique({ where: { barcode: nextBarcode } })).toMatchObject({ stockItemId: item.id });
    expect(await prisma.barcodeRegistry.findUnique({ where: { barcode: VALID_BARCODE } })).toBeNull();
  });

  it('updates an existing variant barcode identically on the variant and its stock item', async () => {
    const created = await createProduct(admin, variantProductInput({ variants: [variantInput(0, unique('C').toUpperCase())] }) as never);
    const variant = await prisma.productVariant.findFirstOrThrow({ where: { productId: created.id } });
    const item = await prisma.stockItem.findFirstOrThrow({ where: { variantId: variant.id } });
    const product = await prisma.product.findUniqueOrThrow({ where: { id: created.id } });

    const replaced = '2000000000022'; // valid check digit
    await updateProduct(admin, {
      ...variantProductInput({
        variants: [variantInput(0, variant.sku, { id: variant.id, barcode: replaced })],
      }),
      productId: created.id,
      expectedVersion: product.version,
    } as never);

    const variantAfter = await prisma.productVariant.findUniqueOrThrow({ where: { id: variant.id } });
    const itemAfter = await prisma.stockItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(variantAfter.barcode).toBe(replaced);
    expect(itemAfter.barcode).toBe(replaced);
    expect(await prisma.barcodeRegistry.findUnique({ where: { barcode: replaced } })).toMatchObject({ stockItemId: item.id });
    expect(await prisma.barcodeRegistry.findFirst({ where: { barcode: variant.barcode! } })).toBeNull();
  });

  it('keeps the assigned barcode when the edit submits it unchanged or blank', async () => {
    const created = await createProduct(admin, variantProductInput({ variants: [variantInput(0, unique('D').toUpperCase())] }) as never);
    const variant = await prisma.productVariant.findFirstOrThrow({ where: { productId: created.id } });
    const product = await prisma.product.findUniqueOrThrow({ where: { id: created.id } });

    await updateProduct(admin, {
      ...variantProductInput({ variants: [variantInput(0, variant.sku, { id: variant.id, barcode: variant.barcode! })] }),
      productId: created.id,
      expectedVersion: product.version,
    } as never);
    expect((await prisma.productVariant.findUniqueOrThrow({ where: { id: variant.id } })).barcode).toBe(variant.barcode);

    await updateProduct(admin, {
      ...variantProductInput({ variants: [variantInput(0, variant.sku, { id: variant.id })] }),
      productId: created.id,
      expectedVersion: product.version + 1,
    } as never);
    expect((await prisma.productVariant.findUniqueOrThrow({ where: { id: variant.id } })).barcode).toBe(variant.barcode);
  });
});

describe('hidden combinations', () => {
  it('hides an omitted barcode-bearing variant and refuses to recreate its combination', async () => {
    const created = await createProduct(admin, variantProductInput({
      variants: [variantInput(0, unique('E').toUpperCase()), variantInput(1, unique('F').toUpperCase())],
    }) as never);
    const variants = await prisma.productVariant.findMany({ where: { productId: created.id }, orderBy: { position: 'asc' } });
    const product = await prisma.product.findUniqueOrThrow({ where: { id: created.id } });

    // Submit only the first variant: the second (barcode-bearing) is hidden.
    await updateProduct(admin, {
      ...variantProductInput({
        variants: [variantInput(0, variants[0].sku, { id: variants[0].id, barcode: variants[0].barcode! })],
      }),
      productId: created.id,
      expectedVersion: product.version,
    } as never);

    const hidden = await prisma.productVariant.findUniqueOrThrow({ where: { id: variants[1].id } });
    expect(hidden.hiddenAt).not.toBeNull();
    expect(hidden.barcode).toBe(variants[1].barcode);
    expect(await prisma.barcodeRegistry.findUnique({ where: { barcode: variants[1].barcode! } })).not.toBeNull();

    // A payload that re-submits the hidden combination as a NEW variant is
    // rejected — it must be restored, never duplicated.
    await expect(
      updateProduct(admin, {
        ...variantProductInput({
          variants: [
            variantInput(0, variants[0].sku, { id: variants[0].id, barcode: variants[0].barcode! }),
            variantInput(1, unique('G').toUpperCase()),
          ],
        }),
        productId: created.id,
        expectedVersion: product.version + 1,
      } as never),
    ).rejects.toThrow(/hidden/i);
  });
});

describe('persisted attribute-value selection', () => {
  it('stores the submitted selection subset and keeps unselected values available', async () => {
    const created = await createProduct(admin, variantProductInput({
      variants: [variantInput(0, unique('H').toUpperCase())],
      // Red selected; Blue/Green stay unselected but present.
      attributeSelections: [{ attributeId: colour.id, valueIds: [colour.values[0].id] }],
    }) as never);

    const rows = await prisma.productAttributeValue.findMany({
      where: { productAttribute: { productId: created.id } },
    });
    expect(rows).toHaveLength(3);
    expect(rows.find((row) => row.attributeValueId === colour.values[0].id)?.selected).toBe(true);
    expect(rows.find((row) => row.attributeValueId === colour.values[1].id)?.selected).toBe(false);
    // Every value survived (none deleted), so the editor can still offer them.
    expect(rows.filter((row) => row.selected)).toHaveLength(1);
  });

  it('syncs the selection on edit without deleting values referenced by variants', async () => {
    const created = await createProduct(admin, variantProductInput({
      variants: [variantInput(0, unique('I').toUpperCase()), variantInput(1, unique('J').toUpperCase())],
      attributeSelections: [{ attributeId: colour.id, valueIds: [colour.values[0].id, colour.values[1].id] }],
    }) as never);
    const variants = await prisma.productVariant.findMany({ where: { productId: created.id }, orderBy: { position: 'asc' } });
    const product = await prisma.product.findUniqueOrThrow({ where: { id: created.id } });

    // Edit narrows the selection to Red only; both variants stay in the payload.
    await updateProduct(admin, {
      ...variantProductInput({
        variants: [
          variantInput(0, variants[0].sku, { id: variants[0].id, barcode: variants[0].barcode! }),
          variantInput(1, variants[1].sku, { id: variants[1].id, barcode: variants[1].barcode! }),
        ],
        attributeSelections: [{ attributeId: colour.id, valueIds: [colour.values[0].id] }],
      }),
      productId: created.id,
      expectedVersion: product.version,
    } as never);

    const rows = await prisma.productAttributeValue.findMany({ where: { productAttribute: { productId: created.id } } });
    expect(rows).toHaveLength(3);
    expect(rows.find((row) => row.attributeValueId === colour.values[0].id)?.selected).toBe(true);
    expect(rows.find((row) => row.attributeValueId === colour.values[1].id)?.selected).toBe(false);
    // The Blue variant still exists and still references Blue — deselecting a
    // value never breaks an existing variant.
    expect(await prisma.productVariantAttribute.count({ where: { variantId: variants[1].id, attributeId: colour.id, attributeValueId: colour.values[1].id } })).toBe(1);
  });
});
