import 'server-only';

import fs from 'node:fs/promises';

import { prisma } from '@/lib/db';
import { can, requireGlobalPermission } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { resolveUpload } from '@/lib/storage';
import { getMediaContext } from '@/features/media/server';
import { resolveAssetForKey } from '@/features/media/server';
import { storageKeyFromUrl } from '@/features/media/domain/keys';
import { DEFAULT_VARIANT_LABEL } from '@/features/catalogue/domain/constants';
import { productExportFilterSchema, type ProductExportFilterInput } from '@/features/catalogue/schemas/transfer.schema';
import {
  emptyTransferWorkbook,
  type TransferImage,
  type TransferWorkbook,
} from '@/features/catalogue/domain/transfer/transfer-model';
import { KEY_PREFIX, localKey, type WorkbookImageRole } from '@/features/catalogue/domain/transfer/workbook-schema';
import type { XlsxImage } from '@/lib/xlsx';

/**
 * Product export.
 *
 * Reads the catalogue and builds the transfer model plus, where possible, the
 * embedded image binaries. What is exported is decided entirely on the server:
 *
 *  • `products.export` is required;
 *  • cost columns are written only when the caller also holds `costs.view` —
 *    without it the column is not written at all, so a cost can never leak
 *    through a hidden column or a second worksheet;
 *  • costs are read from the correct stock item: the product-level item for a
 *    product without variants, each variant's item for a variant product, and
 *    never both;
 *  • image binaries are read only from this application's own upload directory
 *    (through `resolveUpload`, which refuses anything outside it). A remote
 *    http(s) URL is kept as a reference and never fetched, so export cannot be
 *    turned into an outbound request or an arbitrary file read;
 *  • no ecommerce-site table is read at all, so no site association can appear
 *    in the file.
 */

export type ExportScope = {
  kind: 'ALL' | 'SELECTED' | 'FILTERED';
  /** Explicit product ids (SELECTED). */
  productIds?: string[];
  /** The Product List's current search/filter state (FILTERED). */
  q?: string;
  status?: 'ALL' | 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  productType?: 'ALL' | 'REGULAR' | 'VARIANT';
  categoryId?: string;
  brandId?: string;
  /** Embed image binaries next to the Images worksheet where possible. */
  includeImages?: boolean;
};

export const MAX_EXPORT_PRODUCTS = 2000;
/** Embedded-image budget: enough for a catalogue, small enough to build in a request. */
const MAX_EMBEDDED_IMAGES = 1500;
const MAX_EMBEDDED_BYTES_TOTAL = 60 * 1024 * 1024;

export type ProductExportResult = {
  workbook: TransferWorkbook;
  images: XlsxImage[];
  includeCosts: boolean;
  productCount: number;
  /** Images whose binary could not be embedded, with the reason. */
  imageWarnings: Array<{ productKey: string; url: string; reason: string }>;
  /** Products that were asked for but not found (SELECTED only). */
  missingProductIds: string[];
};

const productSelect = (includeCosts: boolean) => ({
  id: true,
  title: true,
  slug: true,
  baseSku: true,
  productType: true,
  status: true,
  shortDescription: true,
  description: true,
  shortDescriptionContent: true,
  descriptionContent: true,
  sellingPrice: true,
  discountPrice: true,
  lowStockThreshold: true,
  isFeatured: true,
  primaryImage: true,
  seoTitle: true,
  seoDescription: true,
  socialTitle: true,
  socialDescription: true,
  socialImage: true,
  weightGrams: true,
  productLengthMm: true,
  productWidthMm: true,
  productHeightMm: true,
  capacityMl: true,
  strapDropMm: true,
  countryOfOrigin: true,
  warrantyMonths: true,
  warrantyDetails: true,
  sizeGuideOverride: true,
  categoryId: true,
  brandId: true,
  images: { orderBy: { position: 'asc' as const }, select: { url: true, alt: true, position: true } },
  specifications: { orderBy: { position: 'asc' as const }, select: { label: true, value: true, position: true } },
  tags: { orderBy: { label: 'asc' as const }, select: { label: true } },
  categoryAttributes: {
    orderBy: { categoryAttribute: { position: 'asc' as const } },
    select: { categoryAttributeId: true, optionId: true, value: true, option: { select: { value: true } } },
  },
  attributes: {
    orderBy: [{ imagePriority: 'asc' as const }, { attributeId: 'asc' as const }],
    select: {
      attributeId: true,
      imagePriority: true,
      attribute: { select: { name: true, slug: true, supportsImages: true } },
      values: {
        select: { attributeValueId: true, imageUrl: true, attributeValue: { select: { value: true, slug: true } } },
      },
    },
  },
  variants: {
    orderBy: { position: 'asc' as const },
    select: {
      id: true,
      sku: true,
      barcode: true,
      label: true,
      sellingPrice: true,
      discountPrice: true,
      discountDisabled: true,
      lowStockThreshold: true,
      imageUrl: true,
      isActive: true,
      position: true,
      attributes: { select: { attributeId: true, attributeValueId: true, attributeValue: { select: { value: true, slug: true } } } },
      stockItem: includeCosts ? { select: { id: true, currentCost: true } } : { select: { id: true } },
    },
  },
  stockItems: {
    where: { variantId: null },
    select: includeCosts ? { id: true, barcode: true, currentCost: true } : { id: true, barcode: true },
  },
});

/** Builds the workbook model for the requested scope. */
export async function buildProductExport(user: SessionUser, rawScope: ExportScope): Promise<ProductExportResult> {
  requireGlobalPermission(user, 'products.export');
  const scope = productExportFilterSchema.parse(rawScope satisfies ProductExportFilterInput as unknown) as ExportScope;
  const includeCosts = user.isSuperAdmin || can(user, 'costs.view');

  const where = buildWhere(scope);
  const products = await prisma.product.findMany({
    where,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: MAX_EXPORT_PRODUCTS + 1,
    select: productSelect(includeCosts),
  });
  if (products.length > MAX_EXPORT_PRODUCTS) {
    throw new ValidationError(`An export may contain at most ${MAX_EXPORT_PRODUCTS} products. Narrow the selection and try again.`);
  }
  if (products.length === 0) throw new NotFoundError('Products to export');

  const missingProductIds: string[] = [];
  if (scope.kind === 'SELECTED' && scope.productIds?.length) {
    const found = new Set(products.map((product) => product.id));
    for (const id of scope.productIds) if (!found.has(id)) missingProductIds.push(id);
  }

  const model = emptyTransferWorkbook();
  const categoryIds = new Set<string>();
  const brandIds = new Set<string>();
  const attributeIds = new Set<string>();
  const categoryFieldIds = new Set<string>();

  const categoryKeyById = new Map<string, string>();
  const brandKeyById = new Map<string, string>();
  const attributeKeyById = new Map<string, string>();
  const attributeValueKeyById = new Map<string, string>();
  const categoryFieldKeyById = new Map<string, string>();
  const categoryFieldOptionKeyById = new Map<string, string>();
  /** Attribute values the exported products actually use, anywhere in the file. */
  const usedValueIds = new Set<string>();

  // The catalogue definitions referenced by the exported products — and their
  // ancestors, so the category hierarchy in the file is complete.
  for (const product of products) {
    categoryIds.add(product.categoryId);
    if (product.brandId) brandIds.add(product.brandId);
    for (const attribute of product.attributes) {
      attributeIds.add(attribute.attributeId);
      for (const value of attribute.values) usedValueIds.add(value.attributeValueId);
    }
    for (const variant of product.variants) {
      for (const attribute of variant.attributes) {
        attributeIds.add(attribute.attributeId);
        usedValueIds.add(attribute.attributeValueId);
      }
    }
    for (const entry of product.categoryAttributes) categoryFieldIds.add(entry.categoryAttributeId);
  }

  const categories = await loadCategoryHierarchy([...categoryIds]);
  for (const category of categories) categoryKeyById.set(category.id, localKey(KEY_PREFIX.category, categoryKeyById.size));
  const brands = brandIds.size > 0 ? await prisma.brand.findMany({ where: { id: { in: [...brandIds] } }, orderBy: { name: 'asc' }, select: { id: true, name: true, slug: true, isActive: true } }) : [];
  for (const brand of brands) brandKeyById.set(brand.id, localKey(KEY_PREFIX.brand, brandKeyById.size));
  const attributes =
    attributeIds.size > 0
      ? await prisma.attribute.findMany({
          where: { id: { in: [...attributeIds] } },
          orderBy: [{ position: 'asc' }, { name: 'asc' }],
          select: {
            id: true,
            name: true,
            slug: true,
            supportsImages: true,
            isActive: true,
            values: { orderBy: [{ position: 'asc' }, { value: 'asc' }], select: { id: true, value: true, slug: true, isActive: true } },
          },
        })
      : [];
  for (const attribute of attributes) {
    attributeKeyById.set(attribute.id, localKey(KEY_PREFIX.attribute, attributeKeyById.size));
    // Only the values the exported products use get a key and a reference row,
    // so the reference worksheet stays about this export rather than the whole
    // attribute vocabulary.
    for (const value of attribute.values) {
      if (!usedValueIds.has(value.id)) continue;
      attributeValueKeyById.set(value.id, localKey(KEY_PREFIX.attributeValue, attributeValueKeyById.size));
    }
  }
  const categoryFields =
    categoryFieldIds.size > 0
      ? await prisma.categoryAttribute.findMany({
          where: { id: { in: [...categoryFieldIds] } },
          orderBy: [{ position: 'asc' }, { name: 'asc' }],
          select: {
            id: true,
            categoryId: true,
            name: true,
            inputType: true,
            isFilterable: true,
            isActive: true,
            position: true,
            options: { orderBy: [{ position: 'asc' }, { value: 'asc' }], select: { id: true, value: true } },
            category: { select: { name: true } },
          },
        })
      : [];
  for (const field of categoryFields) {
    categoryFieldKeyById.set(field.id, localKey(KEY_PREFIX.categoryField, categoryFieldKeyById.size));
    for (const option of field.options) categoryFieldOptionKeyById.set(option.id, localKey(KEY_PREFIX.categoryFieldOption, categoryFieldOptionKeyById.size));
  }

  const imageWarnings: ProductExportResult['imageWarnings'] = [];
  const pendingImages: Array<{ rowIndex: number; url: string; description: string }> = [];
  let imageCounter = 0;

  products.forEach((product, productIndex) => {
    const productKey = localKey(KEY_PREFIX.product, productIndex);
    const categoryName = categories.find((category) => category.id === product.categoryId)?.name ?? null;
    const brandName = brands.find((brand) => brand.id === product.brandId)?.name ?? null;
    const productStockItem = product.stockItems[0] ?? null;
    const hasVariants = product.productType === 'VARIANT';

    model.products.push({
      key: productKey,
      id: product.id,
      title: product.title,
      slug: product.slug,
      baseSku: product.baseSku,
      productType: product.productType,
      status: product.status,
      categoryId: product.categoryId,
      categoryKey: categoryKeyById.get(product.categoryId) ?? null,
      categoryName,
      brandId: product.brandId,
      brandKey: product.brandId ? (brandKeyById.get(product.brandId) ?? null) : null,
      brandName,
      shortDescription: product.shortDescription,
      description: product.description,
      shortDescriptionContent: product.shortDescriptionContent ? JSON.stringify(product.shortDescriptionContent) : null,
      descriptionContent: product.descriptionContent ? JSON.stringify(product.descriptionContent) : null,
      sellingPrice: product.sellingPrice.toFixed(2),
      discountPrice: product.discountPrice?.toFixed(2) ?? null,
      // Cost and barcode are exported at exactly one level: the product-level
      // stock item for a product without variants, nothing here otherwise.
      currentCost: includeCosts && !hasVariants ? ((productStockItem as { currentCost?: { toFixed(n: number): string } | null } | null)?.currentCost?.toFixed(2) ?? null) : null,
      barcode: hasVariants ? null : (productStockItem?.barcode ?? null),
      lowStockThreshold: product.lowStockThreshold,
      isFeatured: product.isFeatured,
      primaryImage: product.primaryImage,
      seoTitle: product.seoTitle,
      seoDescription: product.seoDescription,
      socialTitle: product.socialTitle,
      socialDescription: product.socialDescription,
      socialImage: product.socialImage,
      weightGrams: product.weightGrams,
      productLengthMm: product.productLengthMm,
      productWidthMm: product.productWidthMm,
      productHeightMm: product.productHeightMm,
      capacityMl: product.capacityMl,
      strapDropMm: product.strapDropMm,
      countryOfOrigin: product.countryOfOrigin,
      warrantyMonths: product.warrantyMonths,
      warrantyDetails: product.warrantyDetails,
      sizeGuideOverride: product.sizeGuideOverride ? JSON.stringify(product.sizeGuideOverride) : null,
      stockItemId: hasVariants ? null : (productStockItem?.id ?? null),
    });

    /* ---- images ------------------------------------------------------- */
    const pushImage = (role: WorkbookImageRole, url: string, options: { alt?: string | null; position?: number; variantKey?: string | null; variantId?: string | null; attributeValueId?: string | null }) => {
      const key = localKey(KEY_PREFIX.image, imageCounter);
      imageCounter += 1;
      const row: TransferImage = {
        key,
        productKey,
        productId: product.id,
        role,
        position: options.position ?? 0,
        url,
        alt: options.alt ?? null,
        variantKey: options.variantKey ?? null,
        variantId: options.variantId ?? null,
        attributeValueId: options.attributeValueId ?? null,
        attributeValueKey: options.attributeValueId ? (attributeValueKeyById.get(options.attributeValueId) ?? null) : null,
        embedded: false,
        embeddedFormat: null,
      };
      model.images.push(row);
      if (scope.includeImages !== false) {
        pendingImages.push({ rowIndex: model.images.length, url, description: `${role.toLowerCase()}-${key}` });
      }
    };

    /*
     * The primary image is stored on the product and is *also* a member of the
     * gallery (the media invariant in `normalizeProductMedia`). Export it once,
     * as the PRIMARY row, and skip the duplicate gallery row — otherwise the
     * same picture appears twice in the workbook and comes back twice on import.
     * The PRIMARY row keeps its own alt text when the gallery row has one.
     */
    const primaryGalleryRow = product.primaryImage ? product.images.find((image) => image.url === product.primaryImage) : undefined;
    if (product.primaryImage) pushImage('PRIMARY', product.primaryImage, { position: 0, alt: primaryGalleryRow?.alt ?? product.title });
    product.images.forEach((image, index) => {
      if (product.primaryImage && image.url === product.primaryImage) return;
      pushImage('GALLERY', image.url, { position: index, alt: image.alt });
    });
    if (product.socialImage) pushImage('SOCIAL', product.socialImage, { position: 0 });

    /* ---- variants ------------------------------------------------------ */
    product.variants.forEach((variant, variantIndex) => {
      const variantKey = localKey(KEY_PREFIX.variant, model.variants.length);
      model.variants.push({
        key: variantKey,
        id: variant.id,
        productKey,
        productId: product.id,
        sku: variant.sku,
        barcode: variant.barcode,
        label: variant.label || DEFAULT_VARIANT_LABEL,
        sellingPrice: variant.sellingPrice?.toFixed(2) ?? null,
        discountPrice: variant.discountPrice?.toFixed(2) ?? null,
        discountDisabled: variant.discountDisabled,
        lowStockThreshold: variant.lowStockThreshold,
        currentCost: includeCosts ? ((variant.stockItem as { currentCost?: { toFixed(n: number): string } | null } | null)?.currentCost?.toFixed(2) ?? null) : null,
        isActive: variant.isActive,
        position: variant.position ?? variantIndex,
        imageUrl: variant.imageUrl,
        stockItemId: variant.stockItem?.id ?? null,
      });
      if (variant.imageUrl) pushImage('VARIANT', variant.imageUrl, { position: variantIndex, variantKey, variantId: variant.id });
      for (const attribute of variant.attributes) {
        model.variantAttributes.push({
          variantKey,
          variantId: variant.id,
          productKey,
          attributeId: attribute.attributeId,
          attributeKey: attributeKeyById.get(attribute.attributeId) ?? null,
          attributeName: product.attributes.find((entry) => entry.attributeId === attribute.attributeId)?.attribute.name ?? null,
          attributeValueId: attribute.attributeValueId,
          attributeValueKey: attributeValueKeyById.get(attribute.attributeValueId) ?? null,
          attributeValue: attribute.attributeValue.value,
        });
      }
    });

    /* ---- product attributes -------------------------------------------- */
    for (const attribute of product.attributes) {
      for (const value of attribute.values) {
        model.productAttributes.push({
          productKey,
          productId: product.id,
          attributeId: attribute.attributeId,
          attributeKey: attributeKeyById.get(attribute.attributeId) ?? null,
          attributeName: attribute.attribute.name,
          imagePriority: attribute.imagePriority,
          attributeValueId: value.attributeValueId,
          attributeValueKey: attributeValueKeyById.get(value.attributeValueId) ?? null,
          attributeValue: value.attributeValue.value,
          valueImageUrl: value.imageUrl,
        });
        if (value.imageUrl) pushImage('ATTRIBUTE_VALUE', value.imageUrl, { attributeValueId: value.attributeValueId, alt: value.attributeValue.value });
      }
      if (attribute.values.length === 0) {
        model.productAttributes.push({
          productKey,
          productId: product.id,
          attributeId: attribute.attributeId,
          attributeKey: attributeKeyById.get(attribute.attributeId) ?? null,
          attributeName: attribute.attribute.name,
          imagePriority: attribute.imagePriority,
          attributeValueId: null,
          attributeValueKey: null,
          attributeValue: null,
          valueImageUrl: null,
        });
      }
    }

    /* ---- category attributes ------------------------------------------- */
    for (const entry of product.categoryAttributes) {
      const field = categoryFields.find((candidate) => candidate.id === entry.categoryAttributeId);
      model.categoryAttributes.push({
        productKey,
        productId: product.id,
        categoryAttributeId: entry.categoryAttributeId,
        categoryFieldKey: categoryFieldKeyById.get(entry.categoryAttributeId) ?? null,
        name: field?.name ?? null,
        inputType: field?.inputType ?? null,
        optionId: entry.optionId,
        optionKey: entry.optionId ? (categoryFieldOptionKeyById.get(entry.optionId) ?? null) : null,
        optionValue: entry.option?.value ?? null,
        value: entry.value,
      });
    }

    /* ---- specifications and tags ---------------------------------------- */
    for (const specification of product.specifications) {
      model.specifications.push({ productKey, productId: product.id, label: specification.label, value: specification.value, position: specification.position });
    }
    for (const tag of product.tags) {
      model.tags.push({ productKey, productId: product.id, label: tag.label });
    }
  });

  /* ---- reference worksheets --------------------------------------------- */
  const hierarchyOf = (id: string): string => {
    const parts: string[] = [];
    let current = categories.find((category) => category.id === id);
    let guard = 0;
    while (current && guard < 20) {
      parts.unshift(current.name);
      current = current.parentId ? categories.find((category) => category.id === current!.parentId) : undefined;
      guard += 1;
    }
    return parts.join(' / ');
  };
  for (const category of categories) {
    model.categories.push({
      key: categoryKeyById.get(category.id)!,
      id: category.id,
      name: category.name,
      slug: category.slug,
      parentId: category.parentId,
      parentKey: category.parentId ? (categoryKeyById.get(category.parentId) ?? null) : null,
      parentName: category.parentId ? (categories.find((entry) => entry.id === category.parentId)?.name ?? null) : null,
      hierarchy: hierarchyOf(category.id),
      isActive: category.isActive,
    });
  }
  for (const brand of brands) {
    model.brands.push({ key: brandKeyById.get(brand.id)!, id: brand.id, name: brand.name, slug: brand.slug, isActive: brand.isActive });
  }
  for (const attribute of attributes) {
    const referencedValues = attribute.values.filter((value) => usedValueIds.has(value.id));
    if (referencedValues.length === 0) {
      model.attributes.push({
        attributeKey: attributeKeyById.get(attribute.id)!,
        attributeId: attribute.id,
        attributeName: attribute.name,
        attributeSlug: attribute.slug,
        supportsImages: attribute.supportsImages,
        attributeIsActive: attribute.isActive,
        attributeValueKey: '',
        attributeValueId: null,
        attributeValue: '',
        attributeValueSlug: '',
        attributeValueIsActive: true,
      });
      continue;
    }
    for (const value of referencedValues) {
      model.attributes.push({
        attributeKey: attributeKeyById.get(attribute.id)!,
        attributeId: attribute.id,
        attributeName: attribute.name,
        attributeSlug: attribute.slug,
        supportsImages: attribute.supportsImages,
        attributeIsActive: attribute.isActive,
        attributeValueKey: attributeValueKeyById.get(value.id) ?? '',
        attributeValueId: value.id,
        attributeValue: value.value,
        attributeValueSlug: value.slug,
        attributeValueIsActive: value.isActive,
      });
    }
  }
  for (const field of categoryFields) {
    const base = {
      fieldKey: categoryFieldKeyById.get(field.id)!,
      categoryAttributeId: field.id,
      categoryKey: categoryKeyById.get(field.categoryId) ?? null,
      categoryId: field.categoryId,
      categoryName: field.category.name,
      name: field.name,
      inputType: field.inputType,
      isFilterable: field.isFilterable,
      isActive: field.isActive,
      position: field.position,
    };
    if (field.options.length === 0) {
      model.categoryFields.push({ ...base, optionKey: null, optionId: null, optionValue: null });
      continue;
    }
    for (const option of field.options) {
      model.categoryFields.push({ ...base, optionKey: categoryFieldOptionKeyById.get(option.id) ?? null, optionId: option.id, optionValue: option.value });
    }
  }

  /* ---- embedded image binaries ------------------------------------------ */
  const images = scope.includeImages === false ? [] : await embedImages(pendingImages, model, imageWarnings);

  return { workbook: model, images, includeCosts, productCount: products.length, imageWarnings, missingProductIds };
}

function buildWhere(scope: ExportScope) {
  if (scope.kind === 'SELECTED') {
    const ids = (scope.productIds ?? []).filter((id) => typeof id === 'string' && id.length > 0);
    if (ids.length === 0) throw new ValidationError('Select at least one product to export.');
    if (ids.length > MAX_EXPORT_PRODUCTS) throw new ValidationError(`An export may contain at most ${MAX_EXPORT_PRODUCTS} products.`);
    return { id: { in: ids } };
  }
  const where: Record<string, unknown> = {};
  if (scope.q) {
    where.OR = [
      { title: { contains: scope.q, mode: 'insensitive' } },
      { baseSku: { contains: scope.q, mode: 'insensitive' } },
      { variants: { some: { sku: { contains: scope.q, mode: 'insensitive' } } } },
    ];
  }
  // "All products" and "matching the current filter" both honour the status
  // filter; the caller decides whether inactive and archived rows are included.
  if (scope.status && scope.status !== 'ALL') where.status = scope.status;
  if (scope.productType && scope.productType !== 'ALL') where.productType = scope.productType;
  if (scope.categoryId) where.categoryId = scope.categoryId;
  if (scope.brandId) where.brandId = scope.brandId;
  return where;
}

/**
 * Reads image binaries for embedding.
 *
 * Only files inside this application's upload directory are ever read:
 * `resolveUpload` refuses anything that resolves outside it, and a remote
 * http(s) URL is never fetched — it stays in the workbook as a reference.
 * Anything that cannot be embedded is reported, never silently dropped.
 */
async function embedImages(
  pending: Array<{ rowIndex: number; url: string; description: string }>,
  model: TransferWorkbook,
  warnings: ProductExportResult['imageWarnings'],
): Promise<XlsxImage[]> {
  const images: XlsxImage[] = [];
  const cache = new Map<string, { data: Uint8Array; format: 'png' | 'jpeg' | 'gif' | 'webp' } | { error: string }>();
  let totalBytes = 0;
  const maxImageBytes = (await getMediaContext()).settings.maxFileSizeBytes;

  for (const entry of pending) {
    const row = model.images[entry.rowIndex - 1];
    if (!row) continue;
    if (images.length >= MAX_EMBEDDED_IMAGES) {
      warnings.push({ productKey: row.productKey, url: row.url, reason: 'The embedded-image limit for one workbook was reached.' });
      continue;
    }
    let cached = cache.get(entry.url);
    if (!cached) {
      cached = await readUploadForEmbedding(entry.url, maxImageBytes);
      cache.set(entry.url, cached);
    }
    if ('error' in cached) {
      warnings.push({ productKey: row.productKey, url: row.url, reason: cached.error });
      continue;
    }
    if (totalBytes + cached.data.byteLength > MAX_EMBEDDED_BYTES_TOTAL) {
      warnings.push({ productKey: row.productKey, url: row.url, reason: 'The workbook image size limit was reached.' });
      continue;
    }
    totalBytes += cached.data.byteLength;
    row.embedded = true;
    row.embeddedFormat = cached.format;
    images.push({
      // The Images worksheet is the 6th sheet in WORKSHEET_ORDER.
      sheetIndex: 5,
      // +1 for the header row: the drawing sits on the row that describes it.
      row: entry.rowIndex,
      // One column past the last declared column, so it is clearly the binary.
      column: 14,
      data: cached.data,
      format: cached.format,
      description: entry.description,
      widthPx: 96,
      heightPx: 96,
    });
  }
  return images;
}

async function readUploadForEmbedding(url: string, maxImageBytes: number): Promise<{ data: Uint8Array; format: 'png' | 'jpeg' | 'gif' | 'webp' } | { error: string }> {
  const context = await getMediaContext().catch(() => null);
  const key = context ? storageKeyFromUrl(url, context.urlConfig) : null;
  if (!key || !context) {
    return { error: 'The image is stored outside this application, so only its URL is included.' };
  }
  try {
    const resolved = await resolveAssetForKey(key);
    if (resolved) {
      const head = await context.provider.head(resolved.asset.storageKey);
      if (!head) return { error: 'The stored image file is missing.' };
      if (head.sizeBytes > maxImageBytes) return { error: 'The stored image is larger than the upload size limit.' };
      const read = await context.provider.get(resolved.asset.storageKey);
      const chunks: Buffer[] = [];
      for await (const chunk of read.body) chunks.push(chunk as Buffer);
      const data = Buffer.concat(chunks);
      const format = detectFormat(data);
      if (!format) return { error: 'The stored file is not a supported image.' };
      return { data: new Uint8Array(data), format };
    }
    // Unregistered legacy file (pre-backfill) on local storage.
    const localPath = resolveUpload(key);
    if (!localPath) return { error: 'The stored image path is not readable.' };
    const stat = await fs.stat(localPath);
    if (!stat.isFile()) return { error: 'The stored image is not a file.' };
    if (stat.size > maxImageBytes) return { error: 'The stored image is larger than the upload size limit.' };
    const data = await fs.readFile(localPath);
    const format = detectFormat(data);
    if (!format) return { error: 'The stored file is not a supported image.' };
    return { data: new Uint8Array(data), format };
  } catch {
    return { error: 'The stored image file is missing.' };
  }
}

function detectFormat(data: Buffer): 'png' | 'jpeg' | 'gif' | 'webp' | null {
  if (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return 'png';
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpeg';
  if (data.length >= 4 && data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46) return 'gif';
  if (data.length >= 12 && data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46) return 'webp';
  return null;
}

/** Categories plus every ancestor, so the hierarchy in the file is complete. */
async function loadCategoryHierarchy(seedIds: string[]) {
  const all = new Map<string, { id: string; name: string; slug: string; parentId: string | null; isActive: boolean }>();
  let frontier = [...new Set(seedIds)];
  let depth = 0;
  while (frontier.length > 0 && depth < 12) {
    const rows = await prisma.category.findMany({ where: { id: { in: frontier } }, select: { id: true, name: true, slug: true, parentId: true, isActive: true } });
    const next: string[] = [];
    for (const row of rows) {
      if (all.has(row.id)) continue;
      all.set(row.id, row);
      if (row.parentId && !all.has(row.parentId)) next.push(row.parentId);
    }
    frontier = next;
    depth += 1;
  }
  // Parents before children so the workbook reads top-down.
  const ordered: typeof all extends Map<string, infer V> ? V[] : never = [];
  const visited = new Set<string>();
  const visit = (id: string, guard = 0) => {
    if (visited.has(id) || guard > 20) return;
    const category = all.get(id);
    if (!category) return;
    if (category.parentId) visit(category.parentId, guard + 1);
    if (!visited.has(id)) {
      visited.add(id);
      ordered.push(category);
    }
  };
  for (const id of all.keys()) visit(id);
  return ordered;
}
