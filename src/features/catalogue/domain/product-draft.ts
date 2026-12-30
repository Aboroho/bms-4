/**
 * Product duplication drafts — pure rules, no storage and no React.
 *
 * Duplication no longer writes anything to the database. Clicking Duplicate
 * fetches the product and builds a *draft*: a plain object the browser keeps in
 * IndexedDB until the person actually submits the create form. These functions
 * are the rules that draft obeys, kept pure so they can be unit-tested without
 * a browser and reused by the draft store and the create form.
 *
 * What a draft copies: every product-level property and catalogue relationship
 * (descriptions, media, specifications, tags, product attributes, category
 * attributes, variants and their settings).
 *
 * What a draft never carries: database ids (of the product, its variants, its
 * stock items, its attribute rows — nothing), barcodes, inventory balances,
 * movements, reservations, order/purchase/transfer history, and any image
 * binary. Ids are dropped so the create form cannot mistake a draft row for an
 * existing database record, and barcodes are blank because the existing
 * server-side creation pipeline generates fresh ones on submit.
 */

import { slugifyProductTitle } from '@/features/catalogue/domain/slug';
import { DEFAULT_VARIANT_LABEL, MAX_SKU_LENGTH } from '@/features/catalogue/domain/constants';

export const DRAFT_SCHEMA_VERSION = 1;

/** `classic-leather-bag` + `527` -> `classic-leather-bag-527`. */
export function withNumericSuffix(value: string, suffix: string, maxLength: number): string {
  const trimmed = value.trim();
  const room = Math.max(1, maxLength - suffix.length - 1);
  const base = trimmed.slice(0, room).replace(/[-_.]+$/, '');
  return `${base || 'item'}-${suffix}`;
}

/** A random three-digit suffix, `100`–`999`, as a string. Generated once per draft. */
export function randomThreeDigitSuffix(random: () => number = Math.random): string {
  const value = Math.floor(random() * 900) + 100;
  return String(Math.min(999, Math.max(100, value)));
}

/**
 * The slug of a duplicated product: the original slug plus the draft's suffix.
 * The suffix is supplied, never generated here, so re-rendering, autosaving or
 * reloading a draft can never change the slug.
 */
export function duplicateSlug(sourceSlug: string, title: string, suffix: string): string {
  const source = sourceSlug.trim() || slugifyProductTitle(title);
  return withNumericSuffix(source.toLowerCase(), suffix, 180);
}

/** The base SKU of a duplicated product: the original base SKU plus the suffix. */
export function duplicateBaseSku(sourceBaseSku: string, suffix: string): string {
  return withNumericSuffix(sourceBaseSku.trim().toUpperCase(), suffix, MAX_SKU_LENGTH);
}

/**
 * The variant SKU for a duplicated product.
 *
 * Variant SKUs always follow the current base SKU — the existing `skuFor` rule
 * the variant matrix uses — so changing the base SKU in the form renames every
 * variant. A draft never carries an independent manual SKU override.
 */
export function duplicateVariantSku(baseSku: string, label: string): string {
  const root = baseSku.trim().toUpperCase() || 'SKU';
  const suffix = label
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 24);
  return `${root}-${suffix || 'VAR'}`.slice(0, MAX_SKU_LENGTH);
}

/**
 * New client-side identity for a draft variant or relationship row.
 *
 * Prefixed so it is visibly not a database cuid, and unique enough that two
 * drafts, or two rows in one draft, can never collide.
 */
export function draftRowId(prefix: string, random: () => number = Math.random): string {
  return `draft-${prefix}-${Date.now().toString(36)}-${Math.floor(random() * 1e9).toString(36)}`;
}

/* -------------------------------------------------------------------------- */
/* Draft shapes                                                               */
/* -------------------------------------------------------------------------- */

export type ProductDraftVariant = {
  /** Client-side identity only. Never a database id. */
  key: string;
  sku: string;
  label: string;
  /** attributeId -> attributeValueId. Shared catalogue ids, not product ids. */
  attributeValueIds: Record<string, string>;
  sellingPrice: string;
  discountPrice: string;
  discountDisabled: boolean;
  lowStockThreshold: string;
  cost: string;
  imageUrl: string;
  isActive: boolean;
  /** Always empty in a draft: barcodes are generated server-side on submit. */
  barcode: '';
};

export type ProductDraft = {
  /** Stable identity of the draft itself (IndexedDB primary key). */
  draftId: string;
  schemaVersion: number;
  /** Auth user the draft belongs to. Drafts are namespaced per user. */
  userId: string;
  createdAt: string;
  updatedAt: string;
  /** Where the draft came from, for the draft list and the banner. */
  sourceProductId: string;
  sourceProductTitle: string;
  /**
   * The one random three-digit suffix for this draft. Generated once, when the
   * draft is created, and never regenerated — not on render, autosave, refresh
   * or edit.
   */
  suffix: string;
  /** Idempotency key reused across retries so a double submit cannot duplicate. */
  idempotencyKey: string;
  /** The create-form values, exactly as `ProductForm` holds them. */
  values: {
    title: string;
    slug: string;
    baseSku: string;
    productType: 'REGULAR' | 'VARIANT';
    categoryId: string;
    brandId: string;
    shortDescription: string;
    description: string;
    descriptionContent: unknown;
    shortDescriptionContent: unknown;
    sellingPrice: string;
    discountPrice: string;
    lowStockThreshold: string;
    isFeatured: boolean;
    seoTitle: string;
    seoDescription: string;
    socialTitle: string;
    socialDescription: string;
    socialImage: string;
    baseCost: string;
    weightGrams: string;
    productLengthMm: string;
    productWidthMm: string;
    productHeightMm: string;
    capacityMl: string;
    strapDropMm: string;
    countryOfOrigin: string;
    warrantyMonths: string;
    warrantyDetails: string;
  };
  /** Duplicated products always start inactive — the existing safety behaviour. */
  status: 'INACTIVE';
  primaryImage: string | null;
  images: Array<{ url: string; alt: string | null }>;
  specifications: Array<{ label: string; value: string }>;
  tags: string[];
  /** Variant axes (shared Attribute ids — those are catalogue definitions, not product rows). */
  attributeIds: string[];
  /** attributeId -> product-specific image priority. */
  attributePriorities: Record<string, number>;
  /** attributeValueId -> image URL. */
  attributeImages: Record<string, string>;
  /** attributeId -> the persisted selected value ids (the generation subset). */
  attributeValueSelection: Record<string, string[]>;
  /** categoryAttributeId -> value. */
  categoryAttributeValues: Record<string, string>;
  sizeGuideOverride: { title?: string | null; notes?: string | null; chart: unknown } | null;
  variants: ProductDraftVariant[];
};

/** The product detail shape duplication reads. Deliberately structural. */
export type DuplicationSource = {
  id: string;
  title: string;
  slug: string;
  baseSku: string;
  productType: 'REGULAR' | 'VARIANT';
  categoryId: string;
  brandId: string | null;
  shortDescription: string | null;
  description: string | null;
  descriptionContent: unknown;
  shortDescriptionContent: unknown;
  sellingPrice: string;
  discountPrice: string | null;
  lowStockThreshold: number | null;
  isFeatured: boolean;
  seoTitle: string | null;
  seoDescription: string | null;
  socialTitle: string | null;
  socialDescription: string | null;
  socialImage: string | null;
  primaryImage: string | null;
  weightGrams: number | null;
  productLengthMm: number | null;
  productWidthMm: number | null;
  productHeightMm: number | null;
  capacityMl: number | null;
  strapDropMm: number | null;
  countryOfOrigin: string | null;
  warrantyMonths: number | null;
  warrantyDetails: string | null;
  sizeGuideOverride: unknown;
  images: Array<{ url: string; alt: string | null }>;
  specifications: Array<{ label: string; value: string }>;
  tags: string[];
  attributeIds: string[];
  attributePriorities: Record<string, number>;
  attributeImages: Record<string, string>;
  /** The source product's persisted per-attribute value selection (generation subset). */
  attributeValueSelection: Record<string, string[]>;
  categoryAttributeValues: Record<string, string>;
  baseCost: string | null;
  variants: Array<{
    label: string;
    attributeValueIds: Record<string, string>;
    sellingPrice: string | null;
    discountPrice: string | null;
    discountDisabled: boolean;
    lowStockThreshold: number | null;
    cost: string | null;
    imageUrl: string | null;
    isActive: boolean;
  }>;
};

export type BuildDraftOptions = {
  userId: string;
  /** Supplied by the caller so tests can pin it; generated once otherwise. */
  suffix?: string;
  draftId?: string;
  idempotencyKey?: string;
  now?: Date;
  random?: () => number;
};

/**
 * Builds a duplication draft from a product.
 *
 * Everything identity-like is rebuilt: no database id survives except the
 * shared catalogue ids that *name* a definition rather than a row (the
 * category, the brand, the Attribute/AttributeValue/CategoryAttribute the
 * product references). Those must be kept or the copy could not reference the
 * same definitions — and the create form resolves them against the catalogue
 * exactly as it does for a product created by hand.
 */
export function buildProductDraft(source: DuplicationSource, options: BuildDraftOptions): ProductDraft {
  const random = options.random ?? Math.random;
  const now = options.now ?? new Date();
  const suffix = options.suffix ?? randomThreeDigitSuffix(random);
  const timestamp = now.toISOString();
  const baseSku = duplicateBaseSku(source.baseSku, suffix);

  return {
    draftId: options.draftId ?? draftRowId('product', random),
    schemaVersion: DRAFT_SCHEMA_VERSION,
    userId: options.userId,
    createdAt: timestamp,
    updatedAt: timestamp,
    sourceProductId: source.id,
    sourceProductTitle: source.title,
    suffix,
    idempotencyKey: options.idempotencyKey ?? draftRowId('idem', random),
    status: 'INACTIVE',
    values: {
      title: source.title,
      slug: duplicateSlug(source.slug, source.title, suffix),
      baseSku,
      productType: source.productType,
      categoryId: source.categoryId,
      brandId: source.brandId ?? '',
      shortDescription: source.shortDescription ?? '',
      description: source.description ?? '',
      descriptionContent: source.descriptionContent ?? null,
      shortDescriptionContent: source.shortDescriptionContent ?? null,
      sellingPrice: source.sellingPrice,
      discountPrice: source.discountPrice ?? '',
      lowStockThreshold: source.lowStockThreshold === null || source.lowStockThreshold === undefined ? '' : String(source.lowStockThreshold),
      isFeatured: source.isFeatured,
      seoTitle: source.seoTitle ?? '',
      seoDescription: source.seoDescription ?? '',
      socialTitle: source.socialTitle ?? '',
      socialDescription: source.socialDescription ?? '',
      socialImage: source.socialImage ?? '',
      baseCost: source.baseCost ?? '',
      weightGrams: numberToInput(source.weightGrams),
      productLengthMm: numberToInput(source.productLengthMm),
      productWidthMm: numberToInput(source.productWidthMm),
      productHeightMm: numberToInput(source.productHeightMm),
      capacityMl: numberToInput(source.capacityMl),
      strapDropMm: numberToInput(source.strapDropMm),
      countryOfOrigin: source.countryOfOrigin ?? '',
      warrantyMonths: numberToInput(source.warrantyMonths),
      warrantyDetails: source.warrantyDetails ?? '',
    },
    primaryImage: source.primaryImage,
    // Image URLs and alt text are kept; the binaries are never put in the draft.
    images: source.images.map((image) => ({ url: image.url, alt: image.alt ?? null })),
    specifications: source.specifications.map((specification) => ({ label: specification.label, value: specification.value })),
    tags: [...source.tags],
    attributeIds: [...source.attributeIds],
    attributePriorities: { ...source.attributePriorities },
    attributeImages: { ...source.attributeImages },
    attributeValueSelection: Object.fromEntries(
      Object.entries(source.attributeValueSelection).map(([attributeId, valueIds]) => [attributeId, [...valueIds]]),
    ),
    categoryAttributeValues: { ...source.categoryAttributeValues },
    sizeGuideOverride: normalizeSizeGuide(source.sizeGuideOverride),
    variants: source.variants.map((variant) => {
      const label = variant.label || DEFAULT_VARIANT_LABEL;
      return {
        // A fresh client-side identity; the source variant's id is dropped.
        key: draftRowId('variant', random),
        // Always derived from the NEW base SKU, never copied from the source.
        sku: duplicateVariantSku(baseSku, label),
        label,
        attributeValueIds: { ...variant.attributeValueIds },
        sellingPrice: variant.sellingPrice ?? '',
        discountPrice: variant.discountPrice ?? '',
        discountDisabled: variant.discountDisabled,
        lowStockThreshold: numberToInput(variant.lowStockThreshold),
        cost: variant.cost ?? '',
        imageUrl: variant.imageUrl ?? '',
        isActive: variant.isActive,
        // Barcodes are never copied; the creation pipeline generates new ones.
        barcode: '',
      };
    }),
  };
}

function numberToInput(value: number | null | undefined): string {
  return value === null || value === undefined ? '' : String(value);
}

function normalizeSizeGuide(value: unknown): { title?: string | null; notes?: string | null; chart: unknown } | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as { title?: string | null; notes?: string | null; chart?: unknown };
  if (!candidate.chart) return null;
  return { title: candidate.title ?? null, notes: candidate.notes ?? null, chart: candidate.chart };
}

/**
 * Re-derives every variant SKU from the current base SKU.
 *
 * Called whenever the base SKU changes, so variant SKUs can never drift away
 * from the product SKU they belong to — a draft has no independent per-variant
 * SKU override.
 */
export function rebaseVariantSkus(draft: ProductDraft): ProductDraft {
  return {
    ...draft,
    variants: draft.variants.map((variant) => ({ ...variant, sku: duplicateVariantSku(draft.values.baseSku, variant.label) })),
  };
}

/** Short label used in the draft list and the resume banner. */
export function draftTitle(draft: ProductDraft): string {
  return draft.values.title.trim() || draft.sourceProductTitle || 'Untitled product';
}
