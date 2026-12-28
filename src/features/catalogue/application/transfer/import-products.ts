import 'server-only';

import crypto from 'node:crypto';
import { Prisma } from '@prisma/client';

import { prisma } from '@/lib/db';
import { withTransaction, isUniqueConstraintError } from '@/lib/db-utils';
import { slugifyProductTitle } from '@/features/catalogue/domain/slug';
import { DEFAULT_VARIANT_LABEL } from '@/features/catalogue/domain/constants';
import { DomainError, ValidationError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';
import { createProduct } from '@/features/catalogue/application/commands/create-product';
import { getMediaContext } from '@/features/media/server';
import { uploadAssetBuffer } from '@/features/media/server';
import { mediaUrlForKey } from '@/features/media/domain/keys';
import type { CreateProductInput } from '@/features/catalogue/schemas/catalogue.schema';
import type { ImportOptions } from '@/features/catalogue/schemas/transfer.schema';
import type { TransferWorkbook } from '@/features/catalogue/domain/transfer/transfer-model';
import type { ImportPlan, ImportResult } from '@/features/catalogue/domain/transfer/import-plan';

/**
 * Executes an import plan.
 *
 * Every product is created through the **existing** `createProduct` command —
 * the same one the create form calls — so validation, media normalisation,
 * attribute synchronisation, variant/stock-item creation, barcode generation
 * and cost permissions are the existing rules and cannot be bypassed here.
 * This module never writes a Product, ProductVariant or StockItem row itself.
 *
 * Transaction behaviour:
 *   • each product is created in its own transaction (inside `createProduct`),
 *     so a product that fails leaves no partial product, variant or stock item;
 *   • products are processed independently, so one failure never prevents an
 *     unrelated valid product from importing;
 *   • catalogue definitions that the plan says will be created are created
 *     first, each in its own transaction, and are never written over an
 *     existing record.
 *
 * What is deliberately never written: inventory balances, movements,
 * reservations, orders, purchase or transfer history, and any ecommerce-site
 * record. There is no code path here that touches those tables.
 */

export type EmbeddedImageBinary = { key: string; data: Uint8Array; format: 'png' | 'jpeg' | 'gif' | 'webp'; description: string | null };

export type CommitContext = {
  user: SessionUser;
  embeddedImages: Map<string, EmbeddedImageBinary>;
};

export async function commitImportPlan(
  workbook: TransferWorkbook,
  plan: ImportPlan,
  options: ImportOptions,
  context: CommitContext,
): Promise<ImportResult> {
  const result: ImportResult = {
    imported: [],
    skipped: [],
    failed: [],
    createdDefinitions: { categories: 0, brands: 0, attributes: 0 },
    uploadedImages: 0,
    summary: { total: plan.products.length, imported: 0, skipped: 0, failed: 0 },
  };

  /* ---- 1. shared catalogue definitions the plan said it would create --- */
  const categoryIdByKey = new Map<string, string>();
  const brandIdByKey = new Map<string, string>();
  for (const category of plan.categories) {
    if (category.targetId) categoryIdByKey.set(category.key, category.targetId);
  }
  for (const brand of plan.brands) {
    if (brand.targetId) brandIdByKey.set(brand.key, brand.targetId);
  }

  // Parents are created before children: the workbook lists them top-down, and
  // this walk re-checks the parent chain so a hand-edited file still works.
  const categoryByKey = new Map(workbook.categories.map((category) => [category.key, category]));
  const creating = new Set<string>();
  const createdCategories = new Set<string>();

  const ensureCategory = async (key: string, depth = 0): Promise<string | null> => {
    if (!key || depth > 12) return null;
    const planEntry = plan.categories.find((entry) => entry.key === key);
    if (!planEntry) return null;
    if (categoryIdByKey.has(key)) return categoryIdByKey.get(key)!;
    if (planEntry.action !== 'CREATE') return planEntry.targetId;
    if (createdCategories.has(key)) return categoryIdByKey.get(key) ?? null;
    if (creating.has(key)) return null;
    creating.add(key);

    const reference = categoryByKey.get(key);
    let parentId: string | null = null;
    if (reference?.parentKey) {
      parentId = await ensureCategory(reference.parentKey, depth + 1);
      if (!parentId && reference.parentId) {
        const existingParent = await prisma.category.findUnique({ where: { id: reference.parentId }, select: { id: true } });
        parentId = existingParent?.id ?? null;
      }
    }

    // Reuse rather than duplicate: an existing id, slug or name wins.
    const existing =
      (reference?.id ? await prisma.category.findUnique({ where: { id: reference.id }, select: { id: true } }) : null) ??
      (await prisma.category.findFirst({ where: { slug: planEntry.slug }, select: { id: true } }));
    if (existing) {
      categoryIdByKey.set(key, existing.id);
      createdCategories.add(key);
      creating.delete(key);
      return existing.id;
    }

    const created = await createCategoryPreservingId(reference?.id ?? null, {
      name: planEntry.name,
      slug: await uniqueCategorySlug(planEntry.slug || slugifyProductTitle(planEntry.name)),
      parentId,
    });
    categoryIdByKey.set(key, created.id);
    createdCategories.add(key);
    creating.delete(key);
    result.createdDefinitions.categories += 1;
    return created.id;
  };

  for (const category of plan.categories) {
    if (category.action !== 'CREATE') continue;
    try {
      await ensureCategory(category.key);
    } catch (error) {
      plan.issues.push({
        severity: 'error',
        productKey: null,
        code: 'CATEGORY_CREATE_FAILED',
        message: `The category “${category.name}” could not be created: ${describeError(error)}`,
      });
    }
  }

  for (const brand of plan.brands) {
    if (brand.action !== 'CREATE' || brandIdByKey.has(brand.key)) continue;
    const reference = workbook.brands.find((entry) => entry.key === brand.key);
    try {
      const existing =
        (reference?.id ? await prisma.brand.findUnique({ where: { id: reference.id }, select: { id: true } }) : null) ??
        (await prisma.brand.findFirst({ where: { OR: [{ slug: brand.slug }, { name: brand.name }] }, select: { id: true } }));
      if (existing) {
        brandIdByKey.set(brand.key, existing.id);
        continue;
      }
      const created = await createBrandPreservingId(reference?.id ?? null, {
        name: brand.name,
        slug: await uniqueBrandSlug(brand.slug || slugifyProductTitle(brand.name)),
      });
      brandIdByKey.set(brand.key, created.id);
      result.createdDefinitions.brands += 1;
    } catch (error) {
      plan.issues.push({
        severity: 'error',
        productKey: null,
        code: 'BRAND_CREATE_FAILED',
        message: `The brand “${brand.name}” could not be created: ${describeError(error)}`,
      });
    }
  }

  /* ---- 2. embedded images become real uploads -------------------------- */
  const uploadedUrlByImageKey = new Map<string, string>();
  for (const image of plan.images) {
    if (!image.willUpload) continue;
    const binary = context.embeddedImages.get(image.key);
    if (!binary) continue;
    try {
      // A fresh view over the bytes keeps the File constructor's type happy.
      const mediaContext = await getMediaContext();
      const asset = await uploadAssetBuffer(context.user, mediaContext, {
        folderId: null,
        filename: imageFileName(image.key, binary.format),
        declaredMimeType: `image/${binary.format}`,
        body: Buffer.from(binary.data),
      });
      uploadedUrlByImageKey.set(image.key, mediaUrlForKey(asset.storageKey, mediaContext.urlConfig));
      result.uploadedImages += 1;
    } catch (error) {
      plan.issues.push({
        severity: 'warning',
        productKey: image.productKey,
        code: 'IMAGE_UPLOAD_FAILED',
        message: `An embedded image could not be stored (${describeError(error)}). It was not imported rather than being replaced.`,
      });
    }
  }

  /* ---- 3. products, one transaction each -------------------------------- */
  for (const planned of plan.products) {
    const product = workbook.products.find((entry) => entry.key === planned.key);
    if (!product) continue;

    if (planned.outcome === 'SKIP_EXISTS' || planned.outcome === 'SKIP_REQUESTED') {
      result.skipped.push({
        key: planned.key,
        title: planned.title,
        baseSku: planned.baseSku,
        status: 'SKIPPED',
        productId: planned.outcome === 'SKIP_EXISTS' ? planned.sourceId : null,
        slug: null,
        variantCount: 0,
        message: planned.reason ?? 'Skipped.',
      });
      continue;
    }
    if (planned.outcome === 'BLOCKED') {
      result.failed.push({
        key: planned.key,
        title: planned.title,
        baseSku: planned.baseSku,
        status: 'FAILED',
        productId: null,
        slug: null,
        variantCount: planned.variants.length,
        message: planned.reason ?? 'This product could not be imported.',
      });
      continue;
    }

    try {
      const input = await buildCreateInput({ product, planned, workbook, plan, options, context, categoryIdByKey, brandIdByKey, uploadedUrlByImageKey });
      // The existing creation pipeline: its validation, its transaction, its
      // barcode generation and its cost permission rules.
      const created = await createProduct(context.user, input);
      const stored = await prisma.product.findUnique({ where: { id: created.id }, select: { slug: true, _count: { select: { variants: true } } } });
      result.imported.push({
        key: planned.key,
        title: planned.title,
        baseSku: planned.baseSku,
        status: 'IMPORTED',
        productId: created.id,
        slug: stored?.slug ?? null,
        variantCount: stored?._count.variants ?? 0,
        message: stored && stored.slug !== product.slug && product.slug ? `Imported. The slug “${stored.slug}” was used because “${product.slug}” was taken.` : 'Imported.',
      });
    } catch (error) {
      result.failed.push({
        key: planned.key,
        title: planned.title,
        baseSku: planned.baseSku,
        status: 'FAILED',
        productId: null,
        slug: null,
        variantCount: planned.variants.length,
        message: describeError(error),
      });
    }
  }

  result.summary = {
    total: plan.products.length,
    imported: result.imported.length,
    skipped: result.skipped.length,
    failed: result.failed.length,
  };
  return result;
}

/* -------------------------------------------------------------------------- */
/* Building the create command input                                          */
/* -------------------------------------------------------------------------- */

async function buildCreateInput(args: {
  product: TransferWorkbook['products'][number];
  planned: ImportPlan['products'][number];
  workbook: TransferWorkbook;
  plan: ImportPlan;
  options: ImportOptions;
  context: CommitContext;
  categoryIdByKey: Map<string, string>;
  brandIdByKey: Map<string, string>;
  uploadedUrlByImageKey: Map<string, string>;
}): Promise<CreateProductInput> {
  const { product, planned, workbook, plan, options, context } = args;
  const canEditCosts = context.user.isSuperAdmin || context.user.globalPermissions.has('costs.edit');

  const categoryId =
    planned.category.targetId ??
    (product.categoryKey ? args.categoryIdByKey.get(product.categoryKey) ?? null : null) ??
    (product.categoryId && (await prisma.category.findUnique({ where: { id: product.categoryId }, select: { id: true } }))?.id) ??
    null;
  if (!categoryId) throw new ValidationError('The category for this product could not be resolved.');

  const brandId = planned.brand?.targetId ?? (product.brandKey ? args.brandIdByKey.get(product.brandKey) ?? null : null);

  /* -- images ------------------------------------------------------------- */
  const imageRows = workbook.images.filter((image) => (image.productKey ? image.productKey === product.key : image.productId && image.productId === product.id));
  const resolveUrl = (image: (typeof imageRows)[number]): string | null => {
    const plannedImage = plan.images.find((entry) => entry.key === image.key);
    if (plannedImage?.willUpload) return args.uploadedUrlByImageKey.get(image.key) ?? null;
    if (plannedImage?.problem) return null;
    return image.url.trim() || null;
  };
  /*
   * The gallery is every GALLERY and PRIMARY row, in order. The existing media
   * invariant is that the primary image is *also* a member of the gallery
   * (`normalizeProductMedia` puts it at the front when it is missing), so the
   * PRIMARY row must stay in this list — dropping it here loses the picture
   * entirely on import.
   */
  const gallery = imageRows
    .filter((image) => image.role === 'GALLERY' || image.role === 'PRIMARY')
    .sort((left, right) => {
      // The primary always comes first; gallery rows keep their own order.
      if (left.role === 'PRIMARY' && right.role !== 'PRIMARY') return -1;
      if (right.role === 'PRIMARY' && left.role !== 'PRIMARY') return 1;
      return left.position - right.position;
    })
    .map((image) => ({ url: resolveUrl(image), alt: image.alt }))
    .filter((image): image is { url: string; alt: string | null } => Boolean(image.url))
    .map((image) => ({ url: image.url, alt: image.alt }));
  const primaryRow = imageRows.find((image) => image.role === 'PRIMARY');
  /*
   * `primaryImage: undefined` means "the caller did not touch the primary" to
   * the existing media normalizer, which then drops it. So an explicit `null`
   * must be passed whenever the workbook has no primary image: otherwise the
   * first gallery image becomes the primary and the stored role is lost.
   */
  const primaryImage: string | null =
    (primaryRow ? resolveUrl(primaryRow) : null) ??
    (product.primaryImage && !product.primaryImage.startsWith('/api/uploads/') ? product.primaryImage : null) ??
    null;
  const socialRow = imageRows.find((image) => image.role === 'SOCIAL');
  const socialImage = (socialRow ? resolveUrl(socialRow) : null) ?? (product.socialImage && !product.socialImage.startsWith('/api/uploads/') ? product.socialImage : null);

  /* -- attributes --------------------------------------------------------- */
  const attributeRows = workbook.productAttributes.filter((row) => (row.productKey ? row.productKey === product.key : row.productId && row.productId === product.id));
  const attributeIds: string[] = [];
  const attributePriorities = new Map<string, number>();
  const attributeImages: Array<{ attributeId: string; attributeValueId: string; imageUrl: string | null }> = [];
  for (const row of attributeRows) {
    const attributeTarget = row.attributeKey ? plan.attributes.find((entry) => entry.key === row.attributeKey) : undefined;
    const attributeId = attributeTarget?.targetId ?? row.attributeId;
    if (!attributeId) continue;
    if (!attributeIds.includes(attributeId)) attributeIds.push(attributeId);
    attributePriorities.set(attributeId, row.imagePriority);
    if (row.attributeValueId || row.attributeValueKey) {
      const valueTarget = row.attributeValueKey ? plan.attributeValues.find((entry) => entry.key === row.attributeValueKey) : undefined;
      const valueId = valueTarget?.targetId ?? row.attributeValueId;
      if (valueId) {
        // An attribute-value image may also have been embedded in the workbook.
        const valueImageRow = imageRows.find((image) => image.role === 'ATTRIBUTE_VALUE' && (image.attributeValueKey === row.attributeValueKey || (row.attributeValueId && image.attributeValueId === row.attributeValueId)));
        const url = (valueImageRow ? resolveUrl(valueImageRow) : null) ?? (row.valueImageUrl && !row.valueImageUrl.startsWith('/api/uploads/') ? row.valueImageUrl : null);
        attributeImages.push({ attributeId, attributeValueId: valueId, imageUrl: url });
      }
    }
  }

  /* -- category attributes ------------------------------------------------ */
  const categoryAttributeValues: Array<{ categoryAttributeId: string; value: string | null }> = [];
  for (const row of workbook.categoryAttributes.filter((entry) => (entry.productKey ? entry.productKey === product.key : entry.productId && entry.productId === product.id))) {
    const field = row.categoryAttributeId ? await prisma.categoryAttribute.findUnique({ where: { id: row.categoryAttributeId }, select: { id: true, inputType: true, options: { select: { id: true, value: true } } } }) : null;
    if (!field) continue;
    if (field.inputType === 'SELECT') {
      const option =
        (row.optionId ? field.options.find((entry) => entry.id === row.optionId) : undefined) ??
        (row.optionValue ? field.options.find((entry) => entry.value.toLowerCase() === row.optionValue!.toLowerCase()) : undefined);
      if (!option) throw new ValidationError(`“${row.optionValue ?? row.value}” is not an option of the category field “${field.id}”.`);
      categoryAttributeValues.push({ categoryAttributeId: field.id, value: option.value });
    } else {
      categoryAttributeValues.push({ categoryAttributeId: field.id, value: row.value });
    }
  }

  /* -- variants ----------------------------------------------------------- */
  const variantInputs: CreateProductInput['variants'] = [];
  if (product.productType === 'VARIANT') {
    const plannedByKey = new Map(planned.variants.map((entry) => [entry.key, entry]));
    const variants = workbook.variants
      .filter((variant) => (variant.productKey ? variant.productKey === product.key : variant.productId && variant.productId === product.id))
      .sort((left, right) => left.position - right.position);
    for (const variant of variants) {
      const plannedVariant = plannedByKey.get(variant.key);
      const assignments = workbook.variantAttributes.filter((row) => (row.variantKey ? row.variantKey === variant.key : row.variantId && row.variantId === variant.id));
      const attributeValueIds: Record<string, string> = {};
      for (const row of assignments) {
        const attributeTarget = row.attributeKey ? plan.attributes.find((entry) => entry.key === row.attributeKey) : undefined;
        const attributeId = attributeTarget?.targetId ?? row.attributeId;
        const valueTarget = row.attributeValueKey ? plan.attributeValues.find((entry) => entry.key === row.attributeValueKey) : undefined;
        const valueId = valueTarget?.targetId ?? row.attributeValueId;
        if (attributeId && valueId) attributeValueIds[attributeId] = valueId;
      }
      const variantImageRow = imageRows.find((image) => image.role === 'VARIANT' && (image.variantKey === variant.key || (variant.id && image.variantId === variant.id)));
      const variantImageUrl = (variantImageRow ? resolveUrl(variantImageRow) : null) ?? (variant.imageUrl && !variant.imageUrl.startsWith('/api/uploads/') ? variant.imageUrl : null);
      const barcodePlan = plannedVariant?.barcode;
      variantInputs.push({
        // Never send an id: an import creates, it never re-attaches a row.
        id: undefined,
        sku: (plannedVariant?.sku ?? variant.sku).toUpperCase(),
        barcode: barcodePlan?.action === 'SUPPLIED' ? barcodePlan.value : null,
        label: variant.label || DEFAULT_VARIANT_LABEL,
        attributeValueIds,
        sellingPrice: variant.sellingPrice,
        discountPrice: variant.discountPrice,
        discountDisabled: variant.discountDisabled,
        lowStockThreshold: variant.lowStockThreshold,
        cost: canEditCosts ? (plannedVariant?.cost ?? variant.currentCost) : null,
        imageUrl: variantImageUrl,
        isActive: variant.isActive,
      });
    }
  }

  /* -- specifications and tags ------------------------------------------- */
  const specifications = workbook.specifications
    .filter((row) => (row.productKey ? row.productKey === product.key : row.productId && row.productId === product.id))
    .sort((left, right) => left.position - right.position)
    .map((row) => ({ label: row.label.slice(0, 80), value: row.value.slice(0, 400) }));
  const tags = workbook.tags
    .filter((row) => (row.productKey ? row.productKey === product.key : row.productId && row.productId === product.id))
    .map((row) => ({ label: row.label.slice(0, 60) }));

  const regenerateProductBarcode = plan.issues.some(
    (issue) => issue.productKey === product.key && issue.code === 'BARCODE_REGENERATED',
  );
  const productBarcode =
    product.productType === 'REGULAR' && product.barcode && !regenerateProductBarcode ? product.barcode : null;

  const input: CreateProductInput = {
    title: product.title.trim(),
    slug: product.slug?.trim() ? slugifyProductTitle(product.slug) : null,
    baseSku: planned.baseSku,
    productType: product.productType === 'VARIANT' ? 'VARIANT' : 'REGULAR',
    categoryId,
    brandId,
    shortDescription: product.shortDescription ?? null,
    description: product.description ?? null,
    descriptionContent: parseJson(product.descriptionContent),
    shortDescriptionContent: parseJson(product.shortDescriptionContent),
    sellingPrice: product.sellingPrice,
    discountPrice: product.discountPrice,
    baseCost: canEditCosts && product.productType === 'REGULAR' ? product.currentCost : null,
    barcode: productBarcode,
    lowStockThreshold: product.lowStockThreshold,
    isFeatured: product.isFeatured,
    primaryImage,
    images: gallery,
    seoTitle: product.seoTitle,
    seoDescription: product.seoDescription,
    socialTitle: product.socialTitle,
    socialDescription: product.socialDescription,
    socialImage,
    specifications,
    tags,
    /*
     * Product detail data. These are ordinary product properties, exported by
     * the Products worksheet, so they must come back on import or the round
     * trip silently loses them. Every one of them is optional in the existing
     * create schema, and `null`/absent leaves the existing default untouched.
     */
    weightGrams: product.weightGrams,
    productLengthMm: product.productLengthMm,
    productWidthMm: product.productWidthMm,
    productHeightMm: product.productHeightMm,
    capacityMl: product.capacityMl,
    strapDropMm: product.strapDropMm,
    countryOfOrigin: product.countryOfOrigin,
    warrantyMonths: product.warrantyMonths,
    warrantyDetails: product.warrantyDetails,
    attributeIds,
    attributePriorities: attributeIds.map((attributeId) => ({ attributeId, imagePriority: attributePriorities.get(attributeId) ?? 0 })),
    attributeImages,
    categoryAttributes: categoryAttributeValues,
    sizeGuideOverride: parseSizeGuide(product.sizeGuideOverride),
    variants: variantInputs,
    // Imported products start inactive unless the user explicitly chose to
    // activate them, which is the safer default for a bulk operation.
    status: options.activate ? 'ACTIVE' : 'INACTIVE',
  };
  return input;
}

function parseJson(value: string | null): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function parseSizeGuide(value: string | null): CreateProductInput['sizeGuideOverride'] {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as { title?: string | null; notes?: string | null; chart?: unknown };
    if (!parsed || typeof parsed !== 'object' || !parsed.chart) return null;
    return parsed as CreateProductInput['sizeGuideOverride'];
  } catch {
    return null;
  }
}

function imageFileName(key: string, format: string): string {
  return `${key.toLowerCase()}-${crypto.randomBytes(4).toString('hex')}.${format === 'jpeg' ? 'jpg' : format}`;
}

/**
 * Creates a category, preserving the workbook's id when it is valid and free.
 * When the supplied id cannot be used, a new id is generated — the caller maps
 * the workbook key onto whatever id was actually created.
 */
async function createCategoryPreservingId(suppliedId: string | null, data: { name: string; slug: string; parentId: string | null }) {
  return withTransaction(async (tx) => {
    if (suppliedId && isUsableId(suppliedId)) {
      const taken = await tx.category.findUnique({ where: { id: suppliedId }, select: { id: true } });
      if (!taken) {
        try {
          return await tx.category.create({ data: { id: suppliedId, name: data.name, slug: data.slug, parentId: data.parentId, isActive: true }, select: { id: true } });
        } catch (error) {
          if (!isUniqueConstraintError(error)) throw error;
        }
      }
    }
    return tx.category.create({ data: { name: data.name, slug: data.slug, parentId: data.parentId, isActive: true }, select: { id: true } });
  });
}

async function createBrandPreservingId(suppliedId: string | null, data: { name: string; slug: string }) {
  return withTransaction(async (tx) => {
    if (suppliedId && isUsableId(suppliedId)) {
      const taken = await tx.brand.findUnique({ where: { id: suppliedId }, select: { id: true } });
      if (!taken) {
        try {
          return await tx.brand.create({ data: { id: suppliedId, name: data.name, slug: data.slug, isActive: true }, select: { id: true } });
        } catch (error) {
          if (!isUniqueConstraintError(error)) throw error;
        }
      }
    }
    return tx.brand.create({ data: { name: data.name, slug: data.slug, isActive: true }, select: { id: true } });
  });
}

/** An id we are willing to write: non-empty, bounded, and plainly identifier-shaped. */
function isUsableId(value: string): boolean {
  return value.length > 0 && value.length <= 64 && /^[A-Za-z0-9_-]+$/.test(value);
}

async function uniqueCategorySlug(base: string): Promise<string> {
  let candidate = base || 'category';
  for (let counter = 2; counter < 200; counter += 1) {
    const existing = await prisma.category.findUnique({ where: { slug: candidate }, select: { id: true } });
    if (!existing) return candidate;
    candidate = `${base}-${counter}`;
  }
  return `${base}-${Date.now()}`;
}

async function uniqueBrandSlug(base: string): Promise<string> {
  let candidate = base || 'brand';
  for (let counter = 2; counter < 200; counter += 1) {
    const existing = await prisma.brand.findUnique({ where: { slug: candidate }, select: { id: true } });
    if (!existing) return candidate;
    candidate = `${base}-${counter}`;
  }
  return `${base}-${Date.now()}`;
}

/** Plain-language description of an error, never a raw database message. */
export function describeError(error: unknown): string {
  if (error instanceof DomainError) return error.message;
  if (isUniqueConstraintError(error)) return 'A record with the same unique value already exists.';
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2003') return 'A referenced record no longer exists.';
    if (error.code === 'P2002') return 'A record with the same unique value already exists.';
    return 'The record could not be saved.';
  }
  if (error instanceof Error && error.name === 'ValidationError') return error.message;
  return 'The record could not be saved.';
}

/** Fingerprint that binds a preview to the workbook that produced it. */
export function workbookFingerprint(bytes: Uint8Array, options: ImportOptions): string {
  const hash = crypto.createHash('sha256');
  hash.update(bytes);
  hash.update(JSON.stringify({ activate: options.activate, includeProductKeys: options.includeProductKeys ?? null, resolutions: options.resolutions }));
  return hash.digest('hex').slice(0, 32);
}
