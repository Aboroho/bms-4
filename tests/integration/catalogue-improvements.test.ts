import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createUserContext, resetDatabase, unique } from '../helpers/factories';
import {
  createProduct,
  getProductDetail,
  updateProduct,
  updateProductClassification,
  updateProductContent,
  updateProductMedia,
  upsertCategoryAttributeDefinition,
  setCategoryAttributeActive,
  deleteCategoryAttributeDefinition,
  listCategoryAttributeDefinitions,
  upsertCategorySizeGuide,
  deleteCategorySizeGuide,
  getCategorySizeGuide,
  listCategoryAttributeFields,
} from '@/features/catalogue/server';
import { DomainError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Product catalogue improvements, end to end at the command/query level:
 * rich + legacy descriptions, the primary-image/gallery rules (never
 * auto-picked), category-scoped product attributes and reusable size guides.
 * All additive — existing products keep working with safe defaults.
 */

let prisma: PrismaClient;
let admin: SessionUser & { name: string };
let categoryId: string;
let otherCategoryId: string;

const baseInput = (overrides: Record<string, unknown> = {}) => ({
  title: unique('Improved product'),
  baseSku: unique('IMP').toUpperCase(),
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

const richDoc = (text: string) => ({
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Details' }] },
    { type: 'paragraph', content: [{ type: 'text', text, marks: [{ type: 'bold' }] }] },
  ],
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
  otherCategoryId = (await createCategory(prisma, unique('Shoes'))).id;
});

describe('rich description + legacy compatibility', () => {
  it('stores the structured document, sanitized HTML and derives plain text when description is absent', async () => {
    const { id } = await createProduct(admin, baseInput({ descriptionContent: richDoc('Full-grain leather.') }) as never);
    const product = await prisma.product.findUniqueOrThrow({ where: { id } });
    expect(product.descriptionContent).toBeTruthy();
    expect(product.descriptionHtml).toContain('<h2>Details</h2>');
    expect(product.descriptionHtml).toContain('<strong>Full-grain leather.</strong>');
    expect(product.description).toContain('Details');
    expect(product.description).toContain('Full-grain leather.');
  });

  it('preserves a legacy plain-text description exactly and leaves rich fields null', async () => {
    const { id } = await createProduct(admin, baseInput({ description: 'Legacy plain text\nsecond line' }) as never);
    const product = await prisma.product.findUniqueOrThrow({ where: { id } });
    expect(product.description).toBe('Legacy plain text\nsecond line');
    expect(product.descriptionContent).toBeNull();
    expect(product.descriptionHtml).toBeNull();
  });

  it('a product update that omits both description fields leaves the stored text untouched', async () => {
    const { id } = await createProduct(admin, baseInput({ description: 'Keep me' }) as never);
    const before = await prisma.product.findUniqueOrThrow({ where: { id } });
    // A legacy client that never sends `description` or `descriptionContent`:
    // both keys are genuinely absent from the payload.
    const payload = baseInput({ title: 'Renamed product' }) as Record<string, unknown>;
    delete payload.description;
    delete payload.descriptionContent;
    await updateProduct(admin, {
      ...payload,
      productId: id,
      expectedVersion: before.version,
    } as never);
    const after = await prisma.product.findUniqueOrThrow({ where: { id } });
    expect(after.description).toBe('Keep me');
    expect(after.descriptionHtml).toBeNull();
  });

  it('never stores unsafe HTML: injected markup in rich text is escaped, data: images dropped', async () => {
    const { id } = await createProduct(
      admin,
      baseInput({
        descriptionContent: {
          type: 'doc',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: '<script>alert(1)</script>' }] },
            { type: 'image', attrs: { src: 'data:image/png;base64,AAAA' } },
            { type: 'image', attrs: { src: '/api/uploads/ok.png', alt: 'ok' } },
          ],
        },
      }) as never,
    );
    const product = await prisma.product.findUniqueOrThrow({ where: { id } });
    expect(product.descriptionHtml).not.toContain('<script>');
    expect(product.descriptionHtml).toContain('&lt;script&gt;');
    expect(product.descriptionHtml).not.toContain('base64');
    expect(product.descriptionHtml).toContain('/api/uploads/ok.png');
  });

  it('updateProductContent writes and clears rich content without touching unrelated fields', async () => {
    const { id } = await createProduct(admin, baseInput({ description: 'Original text' }) as never);
    await updateProductContent(admin, { productId: id, descriptionContent: richDoc('New rich text') } as never);
    let product = await prisma.product.findUniqueOrThrow({ where: { id } });
    expect(product.descriptionHtml).toContain('New rich text');
    // Clearing rich content keeps the legacy description column.
    await updateProductContent(admin, { productId: id, descriptionContent: null } as never);
    product = await prisma.product.findUniqueOrThrow({ where: { id } });
    expect(product.descriptionContent).toBeNull();
    expect(product.descriptionHtml).toBeNull();
    expect(product.description).toBeTruthy();
  });

  it('rejects structurally invalid rich content server-side', async () => {
    await expect(createProduct(admin, baseInput({ descriptionContent: 'not a document' }) as never)).rejects.toThrow(DomainError);
  });
});

describe('primary image + gallery rules', () => {
  const images = [
    { url: '/api/uploads/a.png', alt: 'A' },
    { url: '/api/uploads/b.png', alt: null },
    { url: '/api/uploads/c.png', alt: 'C' },
  ];

  it('creating with gallery images but no primary leaves the product without a primary — never auto-picked', async () => {
    const { id } = await createProduct(admin, baseInput({ images }) as never);
    const product = await prisma.product.findUniqueOrThrow({ where: { id }, include: { images: { orderBy: { position: 'asc' } } } });
    expect(product.primaryImage).toBeNull();
    expect(product.images.map((image) => image.url)).toEqual(images.map((image) => image.url));
    expect(product.images.map((image) => image.position)).toEqual([0, 1, 2]);
  });

  it('an explicit primary outside the gallery is added to it', async () => {
    const { id } = await createProduct(admin, baseInput({ images: [images[0]!], primaryImage: '/api/uploads/lead.png' }) as never);
    const product = await prisma.product.findUniqueOrThrow({ where: { id }, include: { images: { orderBy: { position: 'asc' } } } });
    expect(product.primaryImage).toBe('/api/uploads/lead.png');
    expect(product.images.map((image) => image.url)).toEqual(['/api/uploads/lead.png', '/api/uploads/a.png']);
  });

  it('update keeps the stored primary while it stays in the gallery, clears it when removed, never substitutes', async () => {
    const { id } = await createProduct(admin, baseInput({ images, primaryImage: '/api/uploads/b.png' }) as never);
    const loadWithImages = () => prisma.product.findUniqueOrThrow({ where: { id }, include: { images: { orderBy: { position: 'asc' as const } } } });

    let product = await loadWithImages();
    // Reordered gallery, primary untouched by the caller (key genuinely absent).
    const reorderPayload = baseInput({ images: [images[2]!, images[1]!, images[0]!] }) as Record<string, unknown>;
    delete reorderPayload.primaryImage;
    await updateProduct(admin, { ...reorderPayload, productId: id, expectedVersion: product.version } as never);
    product = await loadWithImages();
    expect(product.primaryImage).toBe('/api/uploads/b.png');
    expect(product.images.map((image) => image.url)).toEqual(['/api/uploads/c.png', '/api/uploads/b.png', '/api/uploads/a.png']);

    // Gallery drops the primary without an explicit new one — the product is
    // left WITHOUT a primary (never "first gallery image").
    const dropPayload = baseInput({ images: [images[0]!, images[2]!] }) as Record<string, unknown>;
    delete dropPayload.primaryImage;
    await updateProduct(admin, { ...dropPayload, productId: id, expectedVersion: product.version } as never);
    product = await loadWithImages();
    expect(product.primaryImage).toBeNull();

    // Explicit removal with primaryImage: null.
    await updateProduct(admin, { ...baseInput({ images, primaryImage: '/api/uploads/a.png' }), productId: id, expectedVersion: product.version } as never);
    product = await loadWithImages();
    expect(product.primaryImage).toBe('/api/uploads/a.png');
    await updateProduct(admin, { ...baseInput({ images, primaryImage: null }), productId: id, expectedVersion: product.version } as never);
    product = await loadWithImages();
    expect(product.primaryImage).toBeNull();
  });

  it('updateProductMedia follows the same rule (no auto-pick on the quick editor either)', async () => {
    const { id } = await createProduct(admin, baseInput({ images }) as never);
    // No primaryImage key at all (legacy caller) — stored primary is null, so
    // it stays null; the first gallery image is never promoted.
    await updateProductMedia(admin, { productId: id, images: [images[0]!, images[1]!] } as never);
    let product = await prisma.product.findUniqueOrThrow({ where: { id } });
    expect(product.primaryImage).toBeNull();
    await updateProductMedia(admin, { productId: id, images: [images[0]!, images[1]!], primaryImage: '/api/uploads/b.png' } as never);
    product = await prisma.product.findUniqueOrThrow({ where: { id } });
    expect(product.primaryImage).toBe('/api/uploads/b.png');
  });

  it('rejects more gallery images than the shared limit', async () => {
    const tooMany = Array.from({ length: 13 }, (_, index) => ({ url: `/api/uploads/${index}.png` }));
    await expect(createProduct(admin, baseInput({ images: tooMany }) as never)).rejects.toThrow(/at most 12/);
  });

  it('preserves the variant/attribute/product image inheritance for stock items', async () => {
    const { id } = await createProduct(
      admin,
      baseInput({
        productType: 'VARIANT',
        baseSku: unique('INH').toUpperCase(),
        images,
        primaryImage: '/api/uploads/b.png',
        attributeIds: [],
        variants: [{ sku: unique('INHV').toUpperCase(), label: 'Red', attributeValueIds: {}, sellingPrice: null, cost: null, isActive: true }],
      }) as never,
    );
    const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: id } });
    // Chain unchanged: variant image -> attribute photo -> product primary.
    expect(stockItem.imageUrl).toBe('/api/uploads/b.png');
  });
});

describe('category-scoped product attributes', () => {
  const defineMaterial = () =>
    upsertCategoryAttributeDefinition(admin, {
      categoryId,
      name: 'Material',
      inputType: 'SELECT',
      isFilterable: true,
      options: ['Leather', 'Canvas'],
    });

  it('creates reusable definitions and lists them per category', async () => {
    const material = await defineMaterial();
    await upsertCategoryAttributeDefinition(admin, { categoryId, name: 'Closure', inputType: 'TEXT', isFilterable: false });
    const definitions = await listCategoryAttributeDefinitions(admin, categoryId);
    expect(definitions.map((definition) => definition.name).sort()).toEqual(['Closure', 'Material']);
    expect(definitions.find((definition) => definition.id === material.id)?.options.map((option) => option.value)).toEqual(['Leather', 'Canvas']);
    // Another category does not see them.
    expect(await listCategoryAttributeFields(admin, otherCategoryId)).toEqual([]);
  });

  it('rejects duplicate names in one category and SELECT definitions without options', async () => {
    await defineMaterial();
    await expect(defineMaterial()).rejects.toThrow(/already has an attribute/i);
    await expect(
      upsertCategoryAttributeDefinition(admin, { categoryId, name: 'Lining', inputType: 'SELECT', isFilterable: true, options: [] }),
    ).rejects.toThrow(/at least one option/i);
  });

  it('stores validated product values, rejects foreign categories and unknown options, and clears on empty', async () => {
    const material = await defineMaterial();
    const { id } = await createProduct(admin, baseInput() as never);
    const fields = await listCategoryAttributeFields(admin, categoryId);
    const leatherOption = fields.find((field) => field.id === material.id)!.options.find((option) => option.value === 'Leather')!;

    // Valid SELECT value.
    let product = await prisma.product.findUniqueOrThrow({ where: { id } });
    await updateProduct(admin, {
      ...baseInput(),
      productId: id,
      expectedVersion: product.version,
      categoryAttributes: [{ categoryAttributeId: material.id, value: 'Leather' }],
    } as never);
    let values = await prisma.productCategoryAttribute.findMany({ where: { productId: id } });
    expect(values).toHaveLength(1);
    expect(values[0]?.value).toBe('Leather');
    expect(values[0]?.optionId).toBe(leatherOption.id);

    // Unknown option rejected server-side.
    product = await prisma.product.findUniqueOrThrow({ where: { id } });
    await expect(
      updateProduct(admin, {
        ...baseInput(),
        productId: id,
        expectedVersion: product.version,
        categoryAttributes: [{ categoryAttributeId: material.id, value: 'Silk' }],
      } as never),
    ).rejects.toThrow(/not an option/i);

    // Clearing the value removes the row.
    product = await prisma.product.findUniqueOrThrow({ where: { id } });
    await updateProduct(admin, {
      ...baseInput(),
      productId: id,
      expectedVersion: product.version,
      categoryAttributes: [{ categoryAttributeId: material.id, value: null }],
    } as never);
    values = await prisma.productCategoryAttribute.findMany({ where: { productId: id } });
    expect(values).toHaveLength(0);
  });

  it('rejects attribute definitions belonging to a different category', async () => {
    const foreign = await upsertCategoryAttributeDefinition(admin, { categoryId: otherCategoryId, name: 'Sole', inputType: 'TEXT', isFilterable: true });
    await expect(
      createProduct(admin, baseInput({ categoryAttributes: [{ categoryAttributeId: foreign.id, value: 'Rubber' }] }) as never),
    ).rejects.toThrow(/do not belong to this product category/i);
  });

  it('moving the product to another category prunes values of the old category', async () => {
    const material = await defineMaterial();
    const { id } = await createProduct(
      admin,
      baseInput({ categoryAttributes: [{ categoryAttributeId: material.id, value: 'Canvas' }] }) as never,
    );
    expect(await prisma.productCategoryAttribute.count({ where: { productId: id } })).toBe(1);
    await updateProductClassification(admin, { productId: id, categoryId: otherCategoryId } as never);
    expect(await prisma.productCategoryAttribute.count({ where: { productId: id } })).toBe(0);
  });

  it('archived definitions disappear from the form fields and reject new values; deleting cascades stored values', async () => {
    const material = await defineMaterial();
    const { id } = await createProduct(admin, baseInput({ categoryAttributes: [{ categoryAttributeId: material.id, value: 'Leather' }] }) as never);
    await setCategoryAttributeActive(admin, { attributeId: material.id, isActive: false });
    expect(await listCategoryAttributeFields(admin, categoryId)).toEqual([]);
    await expect(
      createProduct(admin, baseInput({ categoryAttributes: [{ categoryAttributeId: material.id, value: 'Leather' }] }) as never),
    ).rejects.toThrow(/do not belong/i);
    // Existing value survives archiving, and is removed by deletion (cascade).
    expect(await prisma.productCategoryAttribute.count({ where: { productId: id } })).toBe(1);
    await deleteCategoryAttributeDefinition(admin, { attributeId: material.id });
    expect(await prisma.productCategoryAttribute.count({ where: { productId: id } })).toBe(0);
  });
});

describe('size guides', () => {
  const chart = { columns: ['EU', 'UK'], rows: [['40', '6.5'], ['41', '7']] };

  it('upserts a reusable category guide, validates the chart and removes it again', async () => {
    await upsertCategorySizeGuide(admin, { categoryId, title: 'Shoe sizes', notes: 'Unisex', chart });
    const guide = await getCategorySizeGuide(admin, categoryId);
    expect(guide?.chart.columns).toEqual(['EU', 'UK']);
    await expect(
      upsertCategorySizeGuide(admin, { categoryId, chart: { columns: ['EU'], rows: [['40', 'extra']] } }),
    ).rejects.toThrow();
    await deleteCategorySizeGuide(admin, { categoryId });
    expect(await getCategorySizeGuide(admin, categoryId)).toBeNull();
  });

  it('stores a product-level override and rejects invalid ones', async () => {
    const { id } = await createProduct(
      admin,
      baseInput({ sizeGuideOverride: { title: 'Only this product', notes: null, chart } }) as never,
    );
    let product = await prisma.product.findUniqueOrThrow({ where: { id } });
    expect((product.sizeGuideOverride as { title?: string }).title).toBe('Only this product');

    product = await prisma.product.findUniqueOrThrow({ where: { id } });
    await expect(
      updateProduct(admin, {
        ...baseInput({ sizeGuideOverride: { title: null, notes: null, chart: { columns: ['EU', 'UK'], rows: [['only-one-cell']] } } }),
        productId: id,
        expectedVersion: product.version,
      } as never),
    ).rejects.toThrow(/size guide/i);

    // Explicit null removes the override.
    product = await prisma.product.findUniqueOrThrow({ where: { id } });
    await updateProduct(admin, { ...baseInput({ sizeGuideOverride: null }), productId: id, expectedVersion: product.version } as never);
    product = await prisma.product.findUniqueOrThrow({ where: { id } });
    expect(product.sizeGuideOverride).toBeNull();
  });

  it('customer-facing dimensions, origin and warranty persist and are readable from the detail query', async () => {
    const { id } = await createProduct(
      admin,
      baseInput({
        productLengthMm: 320,
        productWidthMm: 120,
        productHeightMm: 280,
        capacityMl: 12000,
        strapDropMm: 250,
        countryOfOrigin: 'Bangladesh',
        warrantyMonths: 12,
        warrantyDetails: 'Covers stitching and zipper faults.',
      }) as never,
    );
    const detail = await getProductDetail(id, admin as never);
    expect(detail.productLengthMm).toBe(320);
    expect(detail.capacityMl).toBe(12000);
    expect(detail.strapDropMm).toBe(250);
    expect(detail.countryOfOrigin).toBe('Bangladesh');
    expect(detail.warrantyMonths).toBe(12);
    expect(detail.warrantyDetails).toContain('zipper');
  });
});
