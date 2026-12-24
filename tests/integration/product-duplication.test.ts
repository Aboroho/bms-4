import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createStore, createUserContext, resetDatabase, stockIn, unique } from '../helpers/factories';
import {
  activateProduct,
  countActiveProducts,
  createProduct,
  deactivateProduct,
  getProductDetail,
  getProductDuplicationSource,
  updateProduct,
} from '@/features/catalogue/server';
import { listProducts, searchStockItems } from '@/features/catalogue/application/queries';
import { isValidEan13 } from '@/lib/barcode';
import { NotFoundError, ForbiddenError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';
import { buildProductDraft, duplicateVariantSku, type ProductDraft } from '@/features/catalogue/domain/product-draft';
import { createProductSchema } from '@/features/catalogue/schemas/catalogue.schema';
import { applyDraftToInitial } from '@/features/catalogue/ui/components/product-draft-loader';
import type { ProductFormInitial } from '@/features/catalogue/ui/components/product-form';

/**
 * Product duplication end to end — the browser-draft workflow.
 *
 * Duplication no longer creates anything on the server. This suite proves the
 * whole chain against a real database:
 *
 *   source product -> duplication source (a read) -> draft (built exactly as
 *   the browser builds it) -> the create form's initial values -> the ordinary
 *   `createProduct` command.
 *
 * It also proves what a draft must NOT contain: no database ids of the product,
 * its variants or its stock items, no barcodes, no inventory and no
 * transactional history.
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

/** The client-side step: read the source, build the draft, prefill the form. */
async function draftFrom(user: SessionUser, productId: string, options: { suffix?: string } = {}): Promise<{ draft: ProductDraft; initial: ProductFormInitial }> {
  const source = await getProductDuplicationSource(user, productId);
  const draft = buildProductDraft(source, { userId: user.id, suffix: options.suffix });
  const emptyInitial = {
    title: '', baseSku: '', productType: 'REGULAR' as const, categoryId: '', brandId: '', shortDescription: '', description: '',
    sellingPrice: '', discountPrice: '', lowStockThreshold: '', isFeatured: false, seoTitle: '', seoDescription: '',
    attributeIds: [], variants: [], images: [], canEditCost: true, canCreate: true,
  } satisfies ProductFormInitial;
  return { draft, initial: applyDraftToInitial(emptyInitial, draft) };
}

/** What the create form submits, built from the prefilled values. */
function createPayloadFrom(initial: ProductFormInitial, overrides: Record<string, unknown> = {}) {
  return {
    title: initial.title,
    slug: initial.slug || null,
    baseSku: initial.baseSku,
    productType: initial.productType,
    categoryId: initial.categoryId,
    brandId: initial.brandId || null,
    shortDescription: initial.shortDescription || null,
    description: initial.description || null,
    descriptionContent: initial.descriptionContent ?? null,
    shortDescriptionContent: initial.shortDescriptionContent ?? null,
    sellingPrice: initial.sellingPrice,
    discountPrice: initial.discountPrice || null,
    baseCost: initial.baseCost || null,
    lowStockThreshold: initial.lowStockThreshold ? Number(initial.lowStockThreshold) : null,
    isFeatured: initial.isFeatured,
    primaryImage: initial.primaryImage ?? null,
    images: initial.images.map((image) => ({ url: image.url, alt: image.alt ?? null })),
    seoTitle: initial.seoTitle || null,
    seoDescription: initial.seoDescription || null,
    socialTitle: initial.socialTitle || null,
    socialDescription: initial.socialDescription || null,
    socialImage: initial.socialImage || null,
    specifications: initial.specifications ?? [],
    tags: (initial.tags ?? []).map((label) => ({ label })),
    attributeIds: initial.attributeIds,
    attributePriorities: Object.entries(initial.attributePriorities ?? {}).map(([attributeId, imagePriority]) => ({ attributeId, imagePriority })),
    attributeImages: Object.entries(initial.attributeImages ?? {}).map(([attributeValueId, imageUrl]) => ({ attributeId: 'x', attributeValueId, imageUrl })),
    categoryAttributes: Object.entries(initial.categoryAttributeValues ?? {}).map(([categoryAttributeId, value]) => ({ categoryAttributeId, value })),
    variants: initial.productType === 'VARIANT'
      ? initial.variants.map((variant) => ({
          // A draft variant carries NO id — that is the point.
          id: undefined,
          sku: variant.sku,
          label: variant.label,
          attributeValueIds: variant.attributeValueIds,
          sellingPrice: variant.sellingPrice.trim() || null,
          discountPrice: variant.discountDisabled ? null : variant.discountPrice.trim() || null,
          discountDisabled: variant.discountDisabled,
          lowStockThreshold: variant.lowStockThreshold.trim() === '' ? null : Number(variant.lowStockThreshold),
          cost: variant.cost.trim() || null,
          imageUrl: variant.imageUrl || null,
          isActive: variant.isActive,
        }))
      : [],
    status: 'INACTIVE' as const,
    idempotencyKey: initial.draft?.idempotencyKey,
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
  categoryId = (await createCategory(prisma, unique('Bags'))).id;
});

describe('building a duplication draft creates nothing in the database', () => {
  it('reads the source without writing any Product, ProductVariant or StockItem', async () => {
    const source = await createProduct(admin, baseInput({ title: 'Leather tote', baseSku: 'TOTE-1' }) as never);
    const before = {
      products: await prisma.product.count(),
      variants: await prisma.productVariant.count(),
      stockItems: await prisma.stockItem.count(),
    };

    const { draft, initial } = await draftFrom(admin, source.id, { suffix: '527' });

    expect(await prisma.product.count()).toBe(before.products);
    expect(await prisma.productVariant.count()).toBe(before.variants);
    expect(await prisma.stockItem.count()).toBe(before.stockItems);

    // The draft is complete enough to open the create form.
    expect(draft.sourceProductId).toBe(source.id);
    expect(draft.values.title).toBe('Leather tote');
    expect(draft.values.slug).toBe('leather-tote-527');
    expect(draft.values.baseSku).toBe('TOTE-1-527');
    expect(draft.status).toBe('INACTIVE');
    expect(initial.title).toBe('Leather tote');
    expect(initial.baseSku).toBe('TOTE-1-527');
    expect(initial.status).toBe('INACTIVE');
  });

  it('rejects an unknown product and refuses a user without the create permission', async () => {
    const source = await createProduct(admin, baseInput({ baseSku: 'GUARD-1' }) as never);
    await expect(getProductDuplicationSource(admin, 'missing-product')).rejects.toBeInstanceOf(NotFoundError);
    const viewer = await createUserContext(prisma, { permissions: ['products.view'] });
    await expect(getProductDuplicationSource(viewer, source.id)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('what a draft contains and what it must never contain', () => {
  it('copies the catalogue information but no database identities, barcodes or inventory', async () => {
    const brand = await prisma.brand.create({ data: { name: unique('Brand'), slug: unique('brand') } });
    const store = await createStore(prisma);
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
      socialImage: '/api/uploads/social.png',
      weightGrams: 480,
      specifications: [{ label: 'Material', value: 'Leather' }],
      tags: [{ label: 'leather' }, { label: 'tote' }],
    }) as never);
    const sourceItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: source.id } });
    await stockIn(prisma, { storeId: store.id, stockItemId: sourceItem.id, quantity: 25 });

    const { draft } = await draftFrom(admin, source.id, { suffix: '527' });

    // Copied catalogue information.
    expect(draft.values.title).toBe('Leather tote');
    expect(draft.values.categoryId).toBe(categoryId);
    expect(draft.values.brandId).toBe(brand.id);
    expect(draft.values.sellingPrice).toBe('750');
    expect(draft.values.discountPrice).toBe('700');
    expect(draft.values.lowStockThreshold).toBe('5');
    expect(draft.values.isFeatured).toBe(true);
    expect(draft.primaryImage).toBe('/api/uploads/primary.png');
    expect(draft.images.map((image) => image.url)).toEqual(['/api/uploads/primary.png', '/api/uploads/side.png']);
    expect(draft.images[0].alt).toBe('front');
    expect(draft.specifications).toEqual([{ label: 'Material', value: 'Leather' }]);
    expect(draft.tags).toEqual(['leather', 'tote']);
    expect(draft.values.weightGrams).toBe('480');
    expect(draft.values.socialImage).toBe('/api/uploads/social.png');
    expect(JSON.stringify(draft.values.descriptionContent)).toContain('Full-grain leather tote.');

    // No database identity of the product, its variants or its stock items.
    // The source product id survives only as `sourceProductId`, which labels
    // the banner; it is never an identity of the record the draft will create.
    const serialised = JSON.stringify({ ...draft, sourceProductId: undefined });
    expect(draft.sourceProductId).toBe(source.id);
    expect(serialised).not.toContain(source.id);
    expect(serialised).not.toContain(sourceItem.id);
    expect(serialised).not.toContain(sourceItem.barcode!);
    expect((draft as unknown as Record<string, unknown>).id).toBeUndefined();
    for (const variant of draft.variants) {
      expect((variant as unknown as Record<string, unknown>).id).toBeUndefined();
      expect(variant.barcode).toBe('');
      expect(variant.key.startsWith('draft-variant-')).toBe(true);
    }
    // No inventory or transactional data.
    expect(serialised).not.toContain('quantity');
    expect(serialised).not.toContain('balance');
  });

  it('keeps the image URLs but never an image binary', async () => {
    const source = await createProduct(admin, baseInput({
      baseSku: 'IMG-1',
      primaryImage: '/api/uploads/primary.png',
      images: [{ url: '/api/uploads/primary.png' }, { url: 'https://cdn.example.test/side.jpg' }],
    }) as never);
    const { draft } = await draftFrom(admin, source.id);
    expect(draft.images.map((image) => image.url)).toEqual(['/api/uploads/primary.png', 'https://cdn.example.test/side.jpg']);
    expect(JSON.stringify(draft)).not.toContain('base64');
    expect(JSON.stringify(draft)).not.toContain('data:image');
  });
});

describe('slug and SKU suffix rules', () => {
  it('generates one three-digit suffix and appends it to the slug and base SKU', async () => {
    const source = await createProduct(admin, baseInput({ title: 'Classic Leather Bag', baseSku: 'BAG-100' }) as never);
    const { draft } = await draftFrom(admin, source.id, { suffix: '527' });
    expect(draft.suffix).toBe('527');
    expect(draft.values.slug).toBe('classic-leather-bag-527');
    expect(draft.values.baseSku).toBe('BAG-100-527');
  });

  it('generates a random three-digit suffix when none is supplied', async () => {
    const source = await createProduct(admin, baseInput({ title: 'Random bag', baseSku: 'RAND-1' }) as never);
    const first = (await draftFrom(admin, source.id)).draft;
    const second = (await draftFrom(admin, source.id)).draft;
    for (const draft of [first, second]) {
      expect(draft.suffix).toMatch(/^[1-9]\d\d$/);
      expect(draft.values.baseSku.endsWith(`-${draft.suffix}`)).toBe(true);
      expect(draft.values.slug.endsWith(`-${draft.suffix}`)).toBe(true);
    }
  });

  it('keeps the same suffix when the draft is rebuilt from stored values', async () => {
    const source = await createProduct(admin, baseInput({ title: 'Stable bag', baseSku: 'STABLE-1' }) as never);
    const { draft } = await draftFrom(admin, source.id, { suffix: '321' });
    // Autosaving / re-rendering / reloading reuses the stored draft object; the
    // suffix is a stored value, so nothing about it can change.
    const reloaded: ProductDraft = JSON.parse(JSON.stringify(draft));
    expect(reloaded.suffix).toBe('321');
    expect(reloaded.values.slug).toBe('stable-bag-321');
    expect(reloaded.values.baseSku).toBe('STABLE-1-321');
  });

  it('regenerates every variant SKU from the current base SKU', async () => {
    const colour = await createAttribute(prisma, 'Colour', ['Red', 'Blue'], { supportsImages: true });
    const source = await createProduct(admin, baseInput({
      baseSku: 'SHIRT-1',
      productType: 'VARIANT',
      attributeIds: [colour.id],
      variants: [
        { sku: 'SHIRT-1-RED', label: null, attributeValueIds: { [colour.id]: colour.values[0].id }, sellingPrice: '950.00', discountPrice: null, discountDisabled: false, lowStockThreshold: 2, cost: null, imageUrl: null, isActive: true },
        { sku: 'SHIRT-1-BLUE', label: null, attributeValueIds: { [colour.id]: colour.values[1].id }, sellingPrice: null, discountPrice: null, discountDisabled: true, lowStockThreshold: null, cost: null, imageUrl: null, isActive: false },
      ],
    }) as never);
    const { draft } = await draftFrom(admin, source.id, { suffix: '527' });

    expect(draft.variants.map((variant) => variant.sku)).toEqual(['SHIRT-1-527-RED', 'SHIRT-1-527-BLUE']);
    // Changing the base SKU renames every variant SKU — no independent override.
    const renamed = draft.variants.map((variant) => duplicateVariantSku('NEWBASE', variant.label));
    expect(renamed).toEqual(['NEWBASE-RED', 'NEWBASE-BLUE']);
    expect(draft.variants.every((variant) => variant.barcode === '')).toBe(true);
    expect(new Set(draft.variants.map((variant) => variant.key)).size).toBe(2);
  });

  it('gives every draft variant a client-side identity the create form cannot mistake for a record', async () => {
    const colour = await createAttribute(prisma, 'Colour', ['Red'], {});
    const source = await createProduct(admin, baseInput({
      baseSku: 'ID-1',
      productType: 'VARIANT',
      attributeIds: [colour.id],
      variants: [
        { sku: 'ID-1-RED', label: null, attributeValueIds: { [colour.id]: colour.values[0].id }, sellingPrice: null, discountPrice: null, discountDisabled: false, lowStockThreshold: null, cost: null, imageUrl: null, isActive: true },
      ],
    }) as never);
    const sourceVariant = await prisma.productVariant.findFirstOrThrow({ where: { productId: source.id } });
    const { initial } = await draftFrom(admin, source.id, { suffix: '111' });

    expect(initial.variants).toHaveLength(1);
    expect(initial.variants[0].id).toBeUndefined();
    expect(initial.variants[0].key.startsWith('draft-variant-')).toBe(true);
    expect(initial.variants[0].key).not.toBe(sourceVariant.id);
    expect(initial.variants[0].barcode).toBeNull();
    // Shared catalogue ids ARE kept, because they name definitions, not rows.
    expect(initial.variants[0].attributeValueIds[colour.id]).toBe(colour.values[0].id);
  });
});

describe('submitting the prefilled draft creates the product', () => {
  it('creates an inactive product with fresh barcodes and no copied inventory', async () => {
    const store = await createStore(prisma);
    const source = await createProduct(admin, baseInput({ title: 'Leather tote', baseSku: 'TOTE-1' }) as never);
    const sourceItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: source.id } });
    await stockIn(prisma, { storeId: store.id, stockItemId: sourceItem.id, quantity: 25 });

    const { initial } = await draftFrom(admin, source.id, { suffix: '527' });
    const payload = createPayloadFrom(initial);
    // The payload is a valid create input for the existing pipeline.
    expect(() => createProductSchema.parse(payload)).not.toThrow();
    const created = await createProduct(admin, payload as never);

    const duplicate = await prisma.product.findUniqueOrThrow({ where: { id: created.id }, include: { stockItems: true, images: true } });
    expect(duplicate.title).toBe('Leather tote');
    expect(duplicate.baseSku).toBe('TOTE-1-527');
    expect(duplicate.slug).toBe('leather-tote-527');
    expect(duplicate.status).toBe('INACTIVE');
    expect(duplicate.stockItems).toHaveLength(1);
    const duplicateItem = duplicate.stockItems[0];
    // A fresh barcode, never the source's.
    expect(duplicateItem.barcode).toBeTruthy();
    expect(isValidEan13(duplicateItem.barcode!)).toBe(true);
    expect(duplicateItem.barcode).not.toBe(sourceItem.barcode);
    expect(duplicateItem.isActive).toBe(false);
    // No inventory or transactional history.
    expect(await prisma.inventoryBalance.count({ where: { stockItemId: duplicateItem.id } })).toBe(0);
    expect(await prisma.inventoryMovement.count({ where: { stockItemId: duplicateItem.id } })).toBe(0);
    expect(await prisma.orderLine.count({ where: { stockItemId: duplicateItem.id } })).toBe(0);
    expect(await prisma.purchaseLine.count({ where: { stockItemId: duplicateItem.id } })).toBe(0);
    expect(await prisma.transferLine.count({ where: { stockItemId: duplicateItem.id } })).toBe(0);
    // The source keeps its stock untouched.
    const sourceBalances = await prisma.inventoryBalance.findMany({ where: { stockItemId: sourceItem.id } });
    expect(sourceBalances.some((balance) => balance.quantity === 25)).toBe(true);
  });

  it('creates variant products with fresh SKUs and barcodes, preserving variant settings', async () => {
    const colour = await createAttribute(prisma, 'Colour', ['Red', 'Blue'], { supportsImages: true });
    const source = await createProduct(admin, baseInput({
      baseSku: 'SHIRT-1',
      productType: 'VARIANT',
      sellingPrice: '900.00',
      lowStockThreshold: 4,
      attributeIds: [colour.id],
      attributeImages: [{ attributeId: colour.id, attributeValueId: colour.values[0].id, imageUrl: '/api/uploads/red.png' }],
      variants: [
        { sku: 'SHIRT-1-RED', label: null, attributeValueIds: { [colour.id]: colour.values[0].id }, sellingPrice: '950.00', discountPrice: null, discountDisabled: false, lowStockThreshold: 2, cost: null, imageUrl: null, isActive: true },
        { sku: 'SHIRT-1-BLUE', label: null, attributeValueIds: { [colour.id]: colour.values[1].id }, sellingPrice: null, discountPrice: null, discountDisabled: true, lowStockThreshold: null, cost: null, imageUrl: '/api/uploads/blue-variant.png', isActive: false },
      ],
    }) as never);
    const sourceVariants = await prisma.productVariant.findMany({ where: { productId: source.id }, include: { attributes: true, stockItem: true }, orderBy: { position: 'asc' } });

    const { initial } = await draftFrom(admin, source.id, { suffix: '527' });
    const created = await createProduct(admin, createPayloadFrom(initial) as never);

    const duplicate = await prisma.product.findUniqueOrThrow({ where: { id: created.id } });
    const duplicateVariants = await prisma.productVariant.findMany({ where: { productId: created.id }, include: { attributes: true, stockItem: true }, orderBy: { position: 'asc' } });
    expect(duplicate.status).toBe('INACTIVE');
    expect(duplicateVariants).toHaveLength(2);
    const sourceBarcodes = new Set(sourceVariants.map((variant) => variant.barcode));
    for (const [index, variant] of duplicateVariants.entries()) {
      const sourceVariant = sourceVariants[index];
      expect(variant.sku.startsWith('SHIRT-1-527')).toBe(true);
      expect(variant.sku).not.toBe(sourceVariant.sku);
      expect(variant.barcode).toBeTruthy();
      expect(isValidEan13(variant.barcode!)).toBe(true);
      expect(sourceBarcodes.has(variant.barcode)).toBe(false);
      expect(variant.stockItem?.barcode).toBe(variant.barcode);
      expect(variant.label).toBe(sourceVariant.label);
      expect(variant.sellingPrice?.toString() ?? null).toBe(sourceVariant.sellingPrice?.toString() ?? null);
      expect(variant.discountDisabled).toBe(sourceVariant.discountDisabled);
      expect(variant.lowStockThreshold).toBe(sourceVariant.lowStockThreshold);
      expect(variant.isActive).toBe(sourceVariant.isActive);
      expect(variant.imageUrl).toBe(sourceVariant.imageUrl);
      expect(variant.attributes.map((attribute) => attribute.attributeValueId).sort()).toEqual(sourceVariant.attributes.map((attribute) => attribute.attributeValueId).sort());
      expect(await prisma.inventoryBalance.count({ where: { stockItemId: variant.stockItem!.id } })).toBe(0);
      expect(await prisma.inventoryMovement.count({ where: { stockItemId: variant.stockItem!.id } })).toBe(0);
    }
    // Per-value attribute images are copied onto fresh attribute rows.
    const duplicateAttributes = await prisma.productAttribute.findMany({ where: { productId: created.id }, include: { values: true } });
    expect(duplicateAttributes).toHaveLength(1);
    expect(duplicateAttributes[0].values.some((value) => value.imageUrl === '/api/uploads/red.png')).toBe(true);
  });

  it('fails cleanly when the base SKU is already taken, leaving no partial records', async () => {
    const source = await createProduct(admin, baseInput({ title: 'Taken SKU', baseSku: 'TAKEN-1' }) as never);
    const { initial } = await draftFrom(admin, source.id, { suffix: '527' });
    // Someone else takes the SKU while the draft was open.
    await createProduct(admin, baseInput({ title: 'Other product', baseSku: 'TAKEN-1-527' }) as never);
    const counts = {
      products: await prisma.product.count(),
      variants: await prisma.productVariant.count(),
      stockItems: await prisma.stockItem.count(),
    };

    await expect(createProduct(admin, createPayloadFrom(initial) as never)).rejects.toThrow();

    expect(await prisma.product.count()).toBe(counts.products);
    expect(await prisma.productVariant.count()).toBe(counts.variants);
    expect(await prisma.stockItem.count()).toBe(counts.stockItems);
  });
});

describe('inactive duplicates stay out of every workflow until activated', () => {
  it('appears on the Product List only, and activation restores normal behaviour', async () => {
    const source = await createProduct(admin, baseInput({ baseSku: 'VIS-1', title: 'Visible source' }) as never);
    const { initial } = await draftFrom(admin, source.id, { suffix: '527' });
    const created = await createProduct(admin, createPayloadFrom(initial) as never);
    const duplicateId = created.id;

    const all = await listProducts({ page: 1, pageSize: 50 });
    expect(all.rows.map((row) => row.id)).toContain(duplicateId);
    const inactive = await listProducts({ status: 'INACTIVE', page: 1, pageSize: 50 });
    expect(inactive.rows.map((row) => row.id)).toEqual([duplicateId]);

    const found = await searchStockItems('VIS-1-527', null, 20);
    expect(found.every((item) => item.productId !== duplicateId)).toBe(true);
    expect(await countActiveProducts()).toBe(1);

    const detail = await getProductDetail(duplicateId, admin);
    expect(detail.status).toBe('INACTIVE');

    await activateProduct(admin, duplicateId);
    const activated = await prisma.product.findUniqueOrThrow({ where: { id: duplicateId }, include: { stockItems: true } });
    expect(activated.status).toBe('ACTIVE');
    expect(activated.stockItems.every((item) => item.isActive)).toBe(true);
    expect(await countActiveProducts()).toBe(2);

    await deactivateProduct(admin, duplicateId, 'Testing the lifecycle');
    const deactivated = await prisma.product.findUniqueOrThrow({ where: { id: duplicateId }, include: { stockItems: true } });
    expect(deactivated.status).toBe('INACTIVE');
    expect(deactivated.stockItems.every((item) => !item.isActive)).toBe(true);
  });

  it('rich short descriptions round-trip through the draft and the product stays editable', async () => {
    const source = await createProduct(admin, baseInput({ baseSku: 'RICH-1', shortDescriptionContent: richDoc('Short and sweet.') }) as never);
    const { initial } = await draftFrom(admin, source.id, { suffix: '527' });
    const created = await createProduct(admin, createPayloadFrom(initial) as never);
    const duplicate = await prisma.product.findUniqueOrThrow({ where: { id: created.id } });
    expect(duplicate.shortDescription).toBe('Short and sweet.');

    await updateProduct(admin, { ...baseInput({ title: 'Renamed duplicate' }), productId: created.id, expectedVersion: duplicate.version } as never);
    const updated = await prisma.product.findUniqueOrThrow({ where: { id: created.id } });
    expect(updated.title).toBe('Renamed duplicate');
    // Editing an inactive product does not silently activate it.
    expect(updated.status).toBe('INACTIVE');
  });
});
