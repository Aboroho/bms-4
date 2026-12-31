import 'server-only';
import { Prisma } from '@prisma/client';
import { type Tx } from '@/lib/db';
import { CACHE_DOMAINS, invalidateCacheDomainsAfterCommit } from '@/lib/cache';
import { attributeImageCandidates, resolveVariantImageDetailed } from '@/features/catalogue/domain/image-inheritance';
import { slugifyProductTitle } from '@/features/catalogue/domain/slug';
import { withTransaction, isUniqueConstraintError } from '@/lib/db-utils';
import { allocateUniqueVariantBarcode, assertValidEan13, claimSellableBarcode, isBarcodeAvailable, isBarcodeUniqueConflict } from '@/lib/barcode';
import { ConflictError, DomainError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { getMediaContext } from '@/features/media/server';
import { syncProductReferences } from '@/features/media/server';

import { reserveIdempotencyKey } from '@/lib/idempotency';
import { decOrNull } from '@/lib/money';
import { DEFAULT_VARIANT_LABEL, MAX_VARIANTS_PER_PRODUCT } from '@/features/catalogue/domain/constants';
import { normalizeProductMedia } from '@/features/catalogue/domain/media';
import { buildProductDetailsData, syncProductCategoryAttributes } from './product-details-sync';
import type { CreateProductInput } from '@/features/catalogue/schemas/catalogue.schema';

import { canEditCosts } from '../../domain/policies/cost-visibility.policy';
import { resolveEffectivePricing } from '@/features/catalogue/domain/pricing';
import type { SessionUser } from '@/lib/auth/session';

export async function createProduct(user: SessionUser, input: CreateProductInput): Promise<{ id: string }> {
  const mayEditCosts = canEditCosts(user);
  if (!mayEditCosts && ((input.baseCost ?? null) !== null || input.variants.some((variant) => (variant.cost ?? null) !== null))) {
    throw new DomainError('You do not have permission to set the unit cost.', 'FORBIDDEN');
  }

  try {
    const result = await (async () => {
      let lastBarcodeError: unknown;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          return await withTransaction(async (tx) => {
      await reserveIdempotencyKey(tx, input.idempotencyKey, 'product.create');

      const category = await tx.category.findUnique({ where: { id: input.categoryId }, select: { id: true, isActive: true } });
      if (!category || !category.isActive) throw new ValidationError('Choose an active category.', { categoryId: ['Choose an active category'] });
      if (input.brandId) {
        const brand = await tx.brand.findUnique({ where: { id: input.brandId }, select: { id: true, isActive: true } });
        if (!brand) throw new ValidationError('Brand not found.', { brandId: ['Brand not found'] });
      }

      // Attribute axes and their allowed values
      const attributeIds = input.productType === 'VARIANT' ? input.attributeIds : [];
      const attributes = attributeIds.length
        ? await tx.attribute.findMany({
            where: { id: { in: attributeIds }, isActive: true },
            orderBy: [{ position: 'asc' }, { id: 'asc' }],
            select: { id: true, name: true, values: { where: { isActive: true }, select: { id: true, value: true }, orderBy: { position: 'asc' } } },
          })
        : [];
      if (attributes.length !== attributeIds.length) throw new ValidationError('One or more attributes are invalid.');

      // A typed slug is honoured; otherwise the title supplies one. Either way
      // it must be unique, so a duplicate suffix is added rather than failing.
      const baseSlug = slugifyProductTitle(input.slug || input.title);
      const slug = await uniqueSlug(tx, baseSlug);

      // Primary/gallery rule: the primary is explicit — never auto-picked from
      // the gallery (see domain/media.ts). Rich descriptions are validated,
      // rendered and sanitized server-side (domain/rich-content.ts).
      const media = normalizeProductMedia({ primaryImage: input.primaryImage, images: input.images });
      const detailsData = buildProductDetailsData(input, 'create');
      // Image-inheritance product fallback keeps its existing priority:
      // primary image, then the first gallery image (variant -> attribute ->
      // product). Only Product.primaryImage itself is never auto-derived.
      const inheritedProductImage = media.primaryImage ?? media.images[0]?.url ?? null;

      /*
       * Create-time status. `undefined` keeps the previous behaviour exactly
       * (the column default, ACTIVE). Browser duplication and product import
       * pass INACTIVE so the new record starts in the existing inactive state.
       * An inactive product's sellable items are deactivated with it, which is
       * what the archive/deactivate lifecycle already does.
       */
      const createInactive = input.status === 'INACTIVE';
      const product = await tx.product.create({
        data: {
          title: input.title,
          slug,
          baseSku: input.baseSku,
          productType: input.productType,
          status: createInactive ? 'INACTIVE' : 'ACTIVE',
          categoryId: input.categoryId,
          brandId: input.brandId || null,
          sellingPrice: new Prisma.Decimal(input.sellingPrice),
          discountPrice: decOrNull(input.discountPrice),
          lowStockThreshold: input.lowStockThreshold ?? null,
          isFeatured: input.isFeatured,
          primaryImage: media.primaryImage,
          ...(detailsData as Record<string, unknown>),
          seoTitle: input.seoTitle,
          seoDescription: input.seoDescription,
          socialTitle: input.socialTitle,
          socialDescription: input.socialDescription,
          socialImage: input.socialImage || null,
        },
        select: { id: true, title: true, baseSku: true, productType: true },
      });

      if (media.images.length > 0) {
        await tx.productImage.createMany({
          data: media.images.map((image, index) => ({ productId: product.id, url: image.url, alt: image.alt ?? null, position: index })),
        });
      }

      // Reusable category-scoped product attributes (Material, Closure, ...).
      await syncProductCategoryAttributes(tx, product.id, input.categoryId, input.categoryAttributes ?? []);

      const specifications = input.specifications ?? [];
      if (specifications.length > 0) {
        await tx.productSpecification.createMany({
          data: specifications.map((specification, index) => ({
            productId: product.id,
            label: specification.label,
            value: specification.value,
            position: index,
          })),
        });
      }
      const tags = uniqueTags((input.tags ?? []).map((tag) => tag.label));
      if (tags.length > 0) {
        await tx.productTag.createMany({ data: tags.map((label) => ({ productId: product.id, label })) });
      }

      /*
       * The product's selected attribute values — the persisted generation
       * subset the edit form restores and regenerates from. Rows exist for
       * every globally active value of the axis (they carry the per-value
       * photos); only the selected ones participate in generation. Callers
       * that do not send a selection (import, older API clients) get their
       * subset derived from the variants they actually submit, below — the
       * same rule the migration used for existing products.
       */
      const selectionInput = input.attributeSelections ?? [];
      const selectionByAttribute = new Map<string, Set<string>>();
      for (const entry of selectionInput) {
        const axis = attributes.find((attribute) => attribute.id === entry.attributeId);
        if (!axis) throw new ValidationError('One or more attribute selections are invalid.', { attributeSelections: ['One or more attribute selections are invalid.'] });
        const known = new Set(axis.values.map((value) => value.id));
        const chosen = new Set<string>();
        for (const valueId of entry.valueIds) {
          if (!known.has(valueId)) {
            throw new ValidationError('One or more attribute selections are invalid.', { attributeSelections: ['One or more attribute selections are invalid.'] });
          }
          chosen.add(valueId);
        }
        selectionByAttribute.set(entry.attributeId, chosen);
      }

      // Attribute axes for variant products
      const productAttributeRows = new Map<string, string>();
      const priorityByAttribute = new Map((input.attributePriorities ?? []).map((entry) => [entry.attributeId, entry.imagePriority]));
      for (const [axisIndex, attribute] of attributes.entries()) {
        const row = await tx.productAttribute.create({
          data: {
            productId: product.id,
            attributeId: attribute.id,
            imagePriority: priorityByAttribute.get(attribute.id) ?? axisIndex,
          },
          select: { id: true },
        });
        productAttributeRows.set(attribute.id, row.id);
        /*
         * The axis' allowed values become rows on the product attribute. They
         * are what an attribute-level photo hangs off, so creating them here
         * means a newly added axis can carry a picture immediately. `selected`
         * marks the generation subset; rows are created for every active value
         * so a photo can attach to an unselected value too.
         */
        if (attribute.values.length > 0) {
          const chosen = selectionByAttribute.get(attribute.id);
          await tx.productAttributeValue.createMany({
            data: attribute.values.map((value) => ({
              productAttributeId: row.id,
              attributeValueId: value.id,
              ...(chosen ? { selected: chosen.has(value.id) } : {}),
            })),
          });
        }
      }
      // Axis photos are stored on those rows, so they are inherited from now on.
      await applyAttributeImages(tx, product.id, input.attributeImages ?? []);

      if (input.productType === 'REGULAR') {
        /*
         * A supplied barcode (import only) is validated and accepted; ordinary
         * creation and browser duplication supply none and get a freshly
         * allocated one, exactly as before.
         */
        const barcode = await resolveSellableBarcode(tx, input.barcode);
        const regularItem = await tx.stockItem.create({
          data: {
            sku: input.baseSku,
            barcode,
            productId: product.id,
            title: input.title,
            variantLabel: null,
            listPrice: new Prisma.Decimal(input.sellingPrice),
            sellingPrice: new Prisma.Decimal(input.sellingPrice),
            discountPrice: decOrNull(input.discountPrice),
            imageUrl: inheritedProductImage,
            isActive: !createInactive,
            lowStockThreshold: input.lowStockThreshold ?? null,
            currentCost: mayEditCosts ? decOrNull(input.baseCost ?? input.variants[0]?.cost) : null,
          },
          select: { id: true },
        });
        // Authoritative race-safe claim: a manual barcode loses here if another
        // transaction took it between the pre-check and this insert.
        await claimSellableBarcode(tx, barcode, regularItem.id, input.barcode ? 'MANUAL' : 'AUTO');
      } else {
        if (input.variants.length > MAX_VARIANTS_PER_PRODUCT) throw new ValidationError(`A product may not exceed ${MAX_VARIANTS_PER_PRODUCT} variants.`);
        // A variant product with no attribute axes always owns one Default variant.
        const variantInputs = input.variants.length > 0
          ? input.variants
          : [{ id: undefined, sku: input.baseSku, label: DEFAULT_VARIANT_LABEL, attributeValueIds: {}, sellingPrice: null, discountPrice: null, discountDisabled: false, lowStockThreshold: null, cost: null, isActive: true }];
        const seen = new Set<string>();
        for (const [index, variantInput] of variantInputs.entries()) {
          const valueIds = Object.values(variantInput.attributeValueIds ?? {});
          const signature = valueIds.slice().sort().join('|');
          if (seen.has(signature)) throw new ValidationError('Duplicate variant combination detected.', { variants: ['Duplicate variant combination detected'] });
          seen.add(signature);

          const resolved = await resolveVariantValues(tx, variantInput.attributeValueIds ?? {}, productAttributeRows);
          const label = attributeIds.length === 0 ? DEFAULT_VARIANT_LABEL : resolved.label;
          // Imported barcodes are validated and accepted; otherwise generated.
          const barcode = await resolveSellableBarcode(tx, variantInput.barcode);
          const variant = await tx.productVariant.create({
            data: {
              productId: product.id,
              sku: variantInput.sku,
              barcode,
              label,
              // Null means "inherit the product price"; the product's own base
              // price is written to the stock item below, never into the variant.
              sellingPrice: decOrNull(variantInput.sellingPrice),
              discountPrice: variantInput.discountDisabled ? null : decOrNull(variantInput.discountPrice ?? null),
              discountDisabled: variantInput.discountDisabled ?? false,
              lowStockThreshold: variantInput.lowStockThreshold ?? null,
              imageUrl: variantInput.imageUrl || null,
              isActive: variantInput.isActive,
              position: index,
            },
            select: { id: true },
          });
          for (const row of resolved.rows) {
            await tx.productVariantAttribute.create({
              data: { variantId: variant.id, attributeId: row.attributeId, attributeValueId: row.attributeValueId },
            });
          }
          /*
           * The variant's own photo wins; only when it has none do we look at the
           * attribute and product images. Passing it through the resolver rather
           * than `variantInput.imageUrl || inherited` keeps that priority in the
           * one place that defines it.
           */
          const inheritedImage = await inheritedVariantImage(
            tx,
            product.id,
            resolved.rows.map((row) => row.attributeValueId),
            inheritedProductImage,
            variantInput.imageUrl,
          );
          const pricing = resolveEffectivePricing(
            { sellingPrice: input.sellingPrice, discountPrice: input.discountPrice },
            { sellingPrice: variantInput.sellingPrice, discountPrice: variantInput.discountPrice, discountDisabled: variantInput.discountDisabled },
          );
          const variantItem = await tx.stockItem.create({
            data: {
              sku: variantInput.sku,
              barcode,
              productId: product.id,
              variantId: variant.id,
              title: input.title,
              variantLabel: label === DEFAULT_VARIANT_LABEL ? null : label,
              listPrice: pricing.listPrice,
              sellingPrice: pricing.sellingPrice,
              discountPrice: pricing.discountPrice,
              // The stock item carries the picture a document would print, so it
              // follows the same variant -> attribute -> product order as the UI.
              imageUrl: inheritedImage,
              // An inactive product's sellable items start deactivated too,
              // mirroring the archive/deactivate lifecycle.
              isActive: createInactive ? false : true,
              lowStockThreshold: variantInput.lowStockThreshold ?? input.lowStockThreshold ?? null,
              currentCost: mayEditCosts ? decOrNull(variantInput.cost) : null,
            },
            select: { id: true },
          });
          await claimSellableBarcode(tx, barcode, variantItem.id, variantInput.barcode ? 'MANUAL' : 'AUTO');
        }

      /*
       * Persisted attribute-value selection when the caller did not send one:
       * the subset the submitted variants actually use — the same rule the
       * migration applied to existing products. With an explicit selection the
       * rows above already carry it (variant values are inside it; a variant
       * value outside the selection is force-selected here because a real
       * variant must remain regenerable).
       */
      const usedByVariants = new Map<string, Set<string>>();
      for (const variantInput of variantInputs) {
        for (const [attributeId, valueId] of Object.entries(variantInput.attributeValueIds ?? {})) {
          if (!usedByVariants.has(attributeId)) usedByVariants.set(attributeId, new Set());
          usedByVariants.get(attributeId)!.add(valueId);
        }
      }
      for (const [attributeId, rowId] of productAttributeRows) {
        const used = usedByVariants.get(attributeId);
        if (!used || used.size === 0) continue;
        await tx.productAttributeValue.updateMany({
          where: { productAttributeId: rowId, attributeValueId: { in: [...used] } },
          data: { selected: true },
        });
      }
      }


      await syncProductReferences(tx, product.id, (await getMediaContext()).urlConfig);
      if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: product.id } });
      await recordActivity(tx, user, {
        module: 'products',
        action: 'PRODUCT_CREATED',
        entityType: 'Product',
        entityId: product.id,
        entityRef: product.baseSku,
        afterData: { title: product.title, productType: product.productType, variants: input.variants.length },
      });
      return { id: product.id };
    });
        } catch (e) {
          lastBarcodeError = e;
          // A validation rejection (bad or duplicate MANUAL barcode) is
          // deterministic — retrying the same input cannot succeed. Only an
          // automatic-allocation collision (rare sequence race) retries with
          // a fresh allocation.
          if (!isBarcodeUniqueConflict(e) || e instanceof ValidationError || attempt === 4) throw e;
        }
      }
      throw lastBarcodeError;
    })();
    await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
    return result;
  } catch (error) {
    throw translateProductError(error, input.baseSku);
  }
}

/**
 * The barcode a sellable item is created with.
 *
 * Without a supplied value this allocates a brand-new one — the behaviour
 * ordinary product creation, the manual barcode form and browser duplication
 * all share. With a supplied value (import, or a manually typed barcode) it is
 * accepted only after server-side validation: it must be a structurally valid
 * EAN-13 and must not already be used by another sellable item. The check
 * here is a fast, friendly pre-check; the authoritative race-safe decision is
 * the registry claim (`claimSellableBarcode`) in the same transaction that
 * writes the item, so a barcode taken concurrently still loses.
 */
export async function resolveSellableBarcode(tx: Tx, supplied?: string | null): Promise<string> {
  const candidate = typeof supplied === 'string' ? supplied.trim() : '';
  if (!candidate) return nextSellableBarcode(tx);
  try {
    assertValidEan13(candidate);
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : 'The supplied barcode is not a valid EAN-13.', {
      barcode: ['A barcode must be 13 digits with a valid check digit.'],
    });
  }
  if (!(await isBarcodeAvailable(tx, candidate))) {
    throw new ValidationError(`The barcode ${candidate} is already used by another item.`, {
      barcode: ['That barcode is already used by another item.'],
    });
  }
  return candidate;
}

export async function nextSellableBarcode(tx: Tx): Promise<string> {
  return allocateUniqueVariantBarcode(tx, async (barcode) => {
    // The registry is the authoritative index; the per-table unique
    // constraints remain as defence in depth for any registry gap.
    const [owner, stockItem, variant] = await Promise.all([
      tx.barcodeRegistry.findUnique({ where: { barcode }, select: { stockItemId: true } }),
      tx.stockItem.findFirst({ where: { barcode }, select: { id: true } }),
      tx.productVariant.findFirst({ where: { barcode }, select: { id: true } }),
    ]);
    return Boolean(owner || stockItem || variant);
  });
}

/**
 * Stores the per-attribute-value photos the form sent.
 *
 * The payload is a flat list of (attribute, value, imageUrl) — including entries
 * whose image was cleared, which must write null rather than being skipped, or a
 * removed photo would silently come back on the next save.
 */
export async function applyAttributeImages(
  tx: Tx,
  productId: string,
  images: NonNullable<CreateProductInput['attributeImages']>,
): Promise<void> {
  if (images.length === 0) return;
  const rows = await tx.productAttributeValue.findMany({
    where: { productAttribute: { productId } },
    select: { id: true, attributeValueId: true },
  });
  const rowByValue = new Map(rows.map((row) => [row.attributeValueId, row.id]));
  for (const entry of images) {
    const rowId = rowByValue.get(entry.attributeValueId);
    // A value that is not part of this product cannot carry one of its images.
    if (!rowId) continue;
    const url = entry.imageUrl?.trim() || null;
    await tx.productAttributeValue.update({ where: { id: rowId }, data: { imageUrl: url } });
  }
}

/**
 * The image a variant falls back to when it has none of its own: the first of
 * its attribute values that carries a photo, else the product image.
 */
async function inheritedVariantImage(
  tx: Tx,
  productId: string,
  attributeValueIds: readonly string[],
  productImage: string | null,
  variantImage?: string | null,
): Promise<string | null> {
  const attributes = await tx.productAttribute.findMany({
    where: { productId },
    orderBy: [{ imagePriority: 'asc' }, { attributeId: 'asc' }],
    select: {
      imagePriority: true,
      attribute: { select: { name: true, supportsImages: true } },
      values: { select: { attributeValueId: true, imageUrl: true, attributeValue: { select: { value: true } } } },
    },
  });
  return resolveVariantImageDetailed({
    variantImage,
    attributeValueIds,
    candidates: attributeImageCandidates(attributes),
    productImage,
  }).url;
}

/** De-duplicates and trims merchandising labels, preserving order. */
export function uniqueTags(labels: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const label of labels) {
    const clean = label.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
  }
  return result;
}

async function resolveVariantValues(
  tx: Tx,
  attributeValueIds: Record<string, string>,
  productAttributeRows: Map<string, string>,
): Promise<{ rows: Array<{ attributeId: string; attributeValueId: string }>; label: string }> {
  const rows: Array<{ attributeId: string; attributeValueId: string }> = [];
  const labels: string[] = [];
  const attributeOrder = new Map([...productAttributeRows.keys()].map((attributeId, index) => [attributeId, index]));
  const entries = Object.entries(attributeValueIds).sort(
    ([left], [right]) => (attributeOrder.get(left) ?? Number.MAX_SAFE_INTEGER) - (attributeOrder.get(right) ?? Number.MAX_SAFE_INTEGER),
  );
  for (const [attributeId, valueId] of entries) {
    if (!productAttributeRows.has(attributeId)) throw new ValidationError('Variant uses an attribute that is not part of this product.');
    const value = await tx.attributeValue.findFirst({
      where: { id: valueId, attributeId, isActive: true },
      select: { id: true, value: true },
    });
    if (!value) throw new ValidationError('Variant attribute value is invalid.');
    rows.push({ attributeId, attributeValueId: value.id });
    labels.push(value.value);
  }
  return { rows, label: labels.length ? labels.join(' / ') : DEFAULT_VARIANT_LABEL };
}

export async function uniqueSlug(tx: Tx, base: string): Promise<string> {
  let candidate = base;
  let counter = 1;
  for (;;) {
    const existing = await tx.product.findUnique({ where: { slug: candidate }, select: { id: true } });
    if (!existing) return candidate;
    counter += 1;
    candidate = `${base}-${counter}`;
  }
}

export function translateProductError(error: unknown, sku: string): Error {
  if (isUniqueConstraintError(error)) {
    return new ConflictError(`The SKU "${sku}" (or a variant SKU) is already used by another product.`);
  }
  return error instanceof Error ? error : new Error('Unknown error');
}
