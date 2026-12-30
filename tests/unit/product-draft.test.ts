import { describe, expect, it } from 'vitest';
import {
  buildProductDraft,
  draftRowId,
  draftTitle,
  duplicateBaseSku,
  duplicateSlug,
  duplicateVariantSku,
  randomThreeDigitSuffix,
  rebaseVariantSkus,
  withNumericSuffix,
  type DuplicationSource,
} from '@/features/catalogue/domain/product-draft';

/**
 * The rules a duplication draft obeys, tested without a browser and without a
 * database. These are the guarantees the requirement names: a stable suffix,
 * blank barcodes, fresh client-side identities, variant SKUs that follow the
 * base SKU, and an inactive duplicate.
 */

const source = (overrides: Partial<DuplicationSource> = {}): DuplicationSource => ({
  id: 'prod_database_id_123',
  // The selection subset is always known for a persisted product; the draft
  // type requires it (the duplication source query returns it directly).
  attributeValueSelection: {},
  title: 'Classic Leather Bag',
  slug: 'classic-leather-bag',
  baseSku: 'BAG-100',
  productType: 'VARIANT',
  categoryId: 'cat_bags',
  brandId: 'brand_acme',
  shortDescription: 'A short summary.',
  description: 'A long description.',
  descriptionContent: { type: 'doc', content: [] },
  shortDescriptionContent: { type: 'doc', content: [] },
  sellingPrice: '1500.00',
  discountPrice: '1400.00',
  lowStockThreshold: 3,
  isFeatured: true,
  seoTitle: 'SEO title',
  seoDescription: 'SEO description',
  socialTitle: 'Social title',
  socialDescription: 'Social description',
  socialImage: '/api/uploads/social.png',
  primaryImage: '/api/uploads/primary.png',
  weightGrams: 480,
  productLengthMm: 300,
  productWidthMm: 200,
  productHeightMm: 100,
  capacityMl: 500,
  strapDropMm: 250,
  countryOfOrigin: 'Bangladesh',
  warrantyMonths: 12,
  warrantyDetails: 'One year',
  sizeGuideOverride: { title: 'Guide', notes: null, chart: { columns: [] } },
  images: [{ url: '/api/uploads/primary.png', alt: 'front' }, { url: 'https://cdn.example.test/side.jpg', alt: null }],
  specifications: [{ label: 'Material', value: 'Leather' }],
  tags: ['leather', 'bag'],
  attributeIds: ['attr_colour'],
  attributePriorities: { attr_colour: 0 },
  attributeImages: { val_red: '/api/uploads/red.png' },
  categoryAttributeValues: { catattr_material: 'Leather' },
  baseCost: '900.00',
  variants: [
    { label: 'Red', attributeValueIds: { attr_colour: 'val_red' }, sellingPrice: '1600.00', discountPrice: null, discountDisabled: false, lowStockThreshold: 2, cost: '950.00', imageUrl: '/api/uploads/red.png', isActive: true },
    { label: 'Blue', attributeValueIds: { attr_colour: 'val_blue' }, sellingPrice: null, discountPrice: null, discountDisabled: true, lowStockThreshold: null, cost: null, imageUrl: null, isActive: false },
  ],
  ...overrides,
});

describe('three-digit suffix generation', () => {
  it('always produces a three-digit value between 100 and 999', () => {
    expect(randomThreeDigitSuffix(() => 0)).toBe('100');
    expect(randomThreeDigitSuffix(() => 0.999999)).toBe('999');
    expect(randomThreeDigitSuffix(() => 0.5)).toBe('550');
    for (let index = 0; index < 200; index += 1) {
      expect(randomThreeDigitSuffix()).toMatch(/^[1-9]\d\d$/);
    }
  });

  it('appends the suffix to the slug and the base SKU as the requirement describes', () => {
    expect(duplicateSlug('classic-leather-bag', 'Classic Leather Bag', '527')).toBe('classic-leather-bag-527');
    expect(duplicateBaseSku('BAG-100', '527')).toBe('BAG-100-527');
    // Upper-cased for SKUs; slugs stay lower-case and slug-shaped.
    expect(duplicateBaseSku('bag-100', '527')).toBe('BAG-100-527');
  });

  it('never exceeds the stored column length', () => {
    const long = 'x'.repeat(200);
    expect(duplicateSlug(long, 'x', '527').length).toBeLessThanOrEqual(180);
    expect(duplicateBaseSku('Y'.repeat(200), '527').length).toBeLessThanOrEqual(80);
    expect(withNumericSuffix('', '527', 20)).toBe('item-527');
  });
});

describe('buildProductDraft', () => {
  it('copies every product property and catalogue relationship', () => {
    const draft = buildProductDraft(source(), { userId: 'user_1', suffix: '527' });
    expect(draft.values.title).toBe('Classic Leather Bag');
    expect(draft.values.slug).toBe('classic-leather-bag-527');
    expect(draft.values.baseSku).toBe('BAG-100-527');
    expect(draft.values.categoryId).toBe('cat_bags');
    expect(draft.values.brandId).toBe('brand_acme');
    expect(draft.values.shortDescription).toBe('A short summary.');
    expect(draft.values.description).toBe('A long description.');
    expect(draft.values.descriptionContent).toEqual({ type: 'doc', content: [] });
    expect(draft.values.sellingPrice).toBe('1500.00');
    expect(draft.values.discountPrice).toBe('1400.00');
    expect(draft.values.baseCost).toBe('900.00');
    expect(draft.values.lowStockThreshold).toBe('3');
    expect(draft.values.isFeatured).toBe(true);
    expect(draft.values.weightGrams).toBe('480');
    expect(draft.values.productLengthMm).toBe('300');
    expect(draft.values.countryOfOrigin).toBe('Bangladesh');
    expect(draft.values.warrantyMonths).toBe('12');
    expect(draft.values.seoTitle).toBe('SEO title');
    expect(draft.values.socialImage).toBe('/api/uploads/social.png');
    expect(draft.primaryImage).toBe('/api/uploads/primary.png');
    expect(draft.images).toEqual([{ url: '/api/uploads/primary.png', alt: 'front' }, { url: 'https://cdn.example.test/side.jpg', alt: null }]);
    expect(draft.specifications).toEqual([{ label: 'Material', value: 'Leather' }]);
    expect(draft.tags).toEqual(['leather', 'bag']);
    expect(draft.attributeIds).toEqual(['attr_colour']);
    expect(draft.attributePriorities).toEqual({ attr_colour: 0 });
    expect(draft.attributeImages).toEqual({ val_red: '/api/uploads/red.png' });
    expect(draft.categoryAttributeValues).toEqual({ catattr_material: 'Leather' });
    expect(draft.sizeGuideOverride).toEqual({ title: 'Guide', notes: null, chart: { columns: [] } });
    expect(draft.variants).toHaveLength(2);
    expect(draft.variants[0].sellingPrice).toBe('1600.00');
    expect(draft.variants[0].lowStockThreshold).toBe('2');
    expect(draft.variants[1].discountDisabled).toBe(true);
    expect(draft.variants[1].isActive).toBe(false);
  });

  it('drops every database identity of the product, its variants and its stock items', () => {
    const draft = buildProductDraft(source(), { userId: 'user_1', suffix: '527' });
    // No field of the draft is the source product's own id. `sourceProductId`
    // is kept deliberately: it labels the banner and never identifies the new
    // record, which has no id at all until it is created.
    expect((draft as unknown as Record<string, unknown>).id).toBeUndefined();
    expect((draft as unknown as Record<string, unknown>).version).toBeUndefined();
    expect((draft as unknown as Record<string, unknown>).stockItemId).toBeUndefined();
    expect((draft as unknown as Record<string, unknown>).productId).toBeUndefined();
    for (const variant of draft.variants) {
      expect((variant as unknown as Record<string, unknown>).id).toBeUndefined();
      expect((variant as unknown as Record<string, unknown>).stockItemId).toBeUndefined();
      expect((variant as unknown as Record<string, unknown>).productId).toBeUndefined();
      expect(variant.key).not.toBe('prod_database_id_123');
    }
    const withoutSourceLabel = JSON.stringify({ ...draft, sourceProductId: undefined });
    expect(withoutSourceLabel).not.toContain('prod_database_id_123');
    // Shared catalogue ids survive, because they name definitions, not rows.
    expect(draft.values.categoryId).toBe('cat_bags');
    expect(draft.values.brandId).toBe('brand_acme');
    expect(draft.variants[0].attributeValueIds).toEqual({ attr_colour: 'val_red' });
  });

  it('leaves every barcode blank and carries no inventory or transactional data', () => {
    const draft = buildProductDraft(source(), { userId: 'user_1', suffix: '527' });
    for (const variant of draft.variants) expect(variant.barcode).toBe('');
    // A product-level barcode is not part of a draft at all.
    expect((draft as unknown as Record<string, unknown>).barcode).toBeUndefined();
    const serialised = JSON.stringify(draft).toLowerCase();
    // The only barcode occurrence is the deliberate empty string on a variant.
    expect(serialised.match(/"barcode":"[^"]*"/g)).toEqual(['"barcode":""', '"barcode":""']);
    for (const forbidden of ['quantity', 'balance', 'movement', 'reservation', 'orderline', 'purchaseline', 'transferline', 'stockitem']) {
      expect(serialised).not.toContain(forbidden);
    }
  });

  it('keeps image URLs and metadata but never an image binary', () => {
    const draft = buildProductDraft(source(), { userId: 'user_1', suffix: '527' });
    expect(draft.images).toHaveLength(2);
    expect(draft.images[0]).toEqual({ url: '/api/uploads/primary.png', alt: 'front' });
    expect(JSON.stringify(draft)).not.toContain('base64');
    expect(JSON.stringify(draft)).not.toContain('data:image');
  });

  it('always starts the duplicate inactive', () => {
    const draft = buildProductDraft(source(), { userId: 'user_1', suffix: '527' });
    expect(draft.status).toBe('INACTIVE');
  });

  it('generates one suffix and stores it on the draft', () => {
    const draft = buildProductDraft(source(), { userId: 'user_1' });
    expect(draft.suffix).toMatch(/^[1-9]\d\d$/);
    expect(draft.values.slug.endsWith(`-${draft.suffix}`)).toBe(true);
    expect(draft.values.baseSku.endsWith(`-${draft.suffix}`)).toBe(true);
    // Rebuilding from the stored draft object cannot change it.
    const roundTripped = JSON.parse(JSON.stringify(draft)) as typeof draft;
    expect(roundTripped.suffix).toBe(draft.suffix);
    expect(roundTripped.values.slug).toBe(draft.values.slug);
  });

  it('gives every draft variant a fresh client-side identity', () => {
    const draft = buildProductDraft(source(), { userId: 'user_1', suffix: '527' });
    const keys = draft.variants.map((variant) => variant.key);
    expect(new Set(keys).size).toBe(2);
    for (const key of keys) expect(key.startsWith('draft-variant-')).toBe(true);
    expect(draft.draftId.startsWith('draft-product-')).toBe(true);
    expect(draftRowId('variant')).not.toBe(draftRowId('variant'));
  });

  it('derives every variant SKU from the new base SKU', () => {
    const draft = buildProductDraft(source(), { userId: 'user_1', suffix: '527' });
    expect(draft.variants.map((variant) => variant.sku)).toEqual(['BAG-100-527-RED', 'BAG-100-527-BLUE']);
    expect(duplicateVariantSku('BAG-100-527', 'Red')).toBe('BAG-100-527-RED');
    expect(duplicateVariantSku('', 'Red')).toBe('SKU-RED');
    expect(duplicateVariantSku('BAG-100-527', '')).toBe('BAG-100-527-VAR');
  });

  it('regenerates every variant SKU when the base SKU changes', () => {
    const draft = buildProductDraft(source(), { userId: 'user_1', suffix: '527' });
    const renamed = rebaseVariantSkus({ ...draft, values: { ...draft.values, baseSku: 'NEWBASE-1' } });
    expect(renamed.variants.map((variant) => variant.sku)).toEqual(['NEWBASE-1-RED', 'NEWBASE-1-BLUE']);
    // The rows keep their identity and their settings; only the SKU follows.
    expect(renamed.variants.map((variant) => variant.key)).toEqual(draft.variants.map((variant) => variant.key));
    expect(renamed.variants.map((variant) => variant.sellingPrice)).toEqual(draft.variants.map((variant) => variant.sellingPrice));
  });

  it('namespaces the draft to the user who created it', () => {
    const mine = buildProductDraft(source(), { userId: 'user_1', suffix: '527' });
    const theirs = buildProductDraft(source(), { userId: 'user_2', suffix: '527' });
    expect(mine.userId).toBe('user_1');
    expect(theirs.userId).toBe('user_2');
    expect(mine.draftId).not.toBe(theirs.draftId);
  });

  it('falls back sensibly when the source is sparse', () => {
    const draft = buildProductDraft(
      source({
        brandId: null,
        discountPrice: null,
        lowStockThreshold: null,
        shortDescription: null,
        description: null,
        descriptionContent: null,
        shortDescriptionContent: null,
        socialImage: null,
        primaryImage: null,
        weightGrams: null,
        warrantyMonths: null,
        sizeGuideOverride: null,
        variants: [],
        specifications: [],
        tags: [],
        images: [],
      }),
      { userId: 'user_1', suffix: '527' },
    );
    expect(draft.values.brandId).toBe('');
    expect(draft.values.discountPrice).toBe('');
    expect(draft.values.lowStockThreshold).toBe('');
    expect(draft.values.baseCost).toBe('900.00');
    expect(draft.variants).toEqual([]);
    expect(draft.images).toEqual([]);
    expect(draft.primaryImage).toBeNull();
    expect(draft.sizeGuideOverride).toBeNull();
    expect(draftTitle(draft)).toBe('Classic Leather Bag');
  });
});
