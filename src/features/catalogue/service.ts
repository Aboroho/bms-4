import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { PRODUCT_ATTRIBUTE_IMAGE_SELECT, resolveVariantImage } from '@/features/catalogue/image-inheritance';
import { slugifyProductTitle } from '@/features/catalogue/slug';
import { withTransaction, isUniqueConstraintError } from '@/lib/db-utils';
import { allocateUniqueVariantBarcode, isBarcodeUniqueConflict } from '@/lib/barcode';
import { ConflictError, DomainError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { reserveIdempotencyKey, recordIdempotencyResult } from '@/lib/idempotency';
import { decOrNull } from '@/lib/money';
import { DEFAULT_VARIANT_LABEL, MAX_VARIANTS_PER_PRODUCT } from '@/features/catalogue/constants';
import type { CreateProductInput, UpdateProductInput } from '@/features/catalogue/schemas';
import type { SessionUser } from '@/lib/auth/session';
import type { PermissionSet } from '@/lib/permissions';

/**
 * Catalogue service.
 *
 * Invariants enforced here:
 *  - REGULAR products own exactly one stock item with `variantId = NULL`.
 *  - VARIANT products own one stock item per variant (a Default variant when
 *    the product has no attribute axes). No other shapes exist.
 *  - Stock identity never changes: variants are matched by id, and a stock item
 *    is created once per variant and reused afterwards.
 *  - Purchase cost is manual. Changing it appends to PurchaseCostHistory and
 *    never touches inventory valuation retroactively.
 */

const productSelect = {
  id: true,
  title: true,
  slug: true,
  baseSku: true,
  productType: true,
  status: true,
  sellingPrice: true,
  discountPrice: true,
  purchaseCost: true,
  primaryImage: true,
  lowStockThreshold: true,
  isFeatured: true,
  description: true,
  seoTitle: true,
  seoDescription: true,
  archivedAt: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  category: { select: { id: true, name: true } },
  brand: { select: { id: true, name: true } },
  attributes: {
    orderBy: { attribute: { position: 'asc' } },
    select: PRODUCT_ATTRIBUTE_IMAGE_SELECT,
  },
  images: { select: { id: true, url: true, alt: true, position: true }, orderBy: { position: 'asc' } },
  variants: {
    select: {
      id: true,
      sku: true,
      barcode: true,
      label: true,
      sellingPrice: true,
      discountPrice: true,
      purchaseCost: true,
      imageUrl: true,
      isActive: true,
      position: true,
      stockItem: { select: { id: true, sku: true } },
      attributes: {
        orderBy: { attributeValue: { attribute: { position: 'asc' } } },
        select: { attributeId: true, attributeValueId: true },
      },
    },
    orderBy: { position: 'asc' },
  },
  stockItems: { select: { id: true, sku: true, barcode: true, variantId: true, isActive: true, listPrice: true, sellingPrice: true, discountPrice: true, imageUrl: true } },
  costHistory: {
    select: { id: true, previousCost: true, newCost: true, reason: true, source: true, changedAt: true, changedById: true },
    orderBy: { changedAt: 'desc' },
    take: 20,
  },
} satisfies Prisma.ProductSelect;

export type ProductDetail = Prisma.ProductGetPayload<{ select: typeof productSelect }>;

type Actor = Pick<SessionUser, 'id' | 'name' | 'isAdministrator'> & { permissions?: PermissionSet };

async function nextSellableBarcode(tx: Tx): Promise<string> {
  return allocateUniqueVariantBarcode(tx, async (barcode) => {
    const [stockItem, variant] = await Promise.all([
      tx.stockItem.findFirst({ where: { barcode }, select: { id: true } }),
      tx.productVariant.findFirst({ where: { barcode }, select: { id: true } }),
    ]);
    return Boolean(stockItem || variant);
  });
}

function requiresCostVisibility(user: Actor): boolean {
  if (user.isAdministrator) return true;
  return user.permissions ? user.permissions.has('costs.view') : false;
}

/** Strips cost fields for users without `costs.view`. */
export function redactCosts(product: ProductDetail, showCosts: boolean): ProductDetail {
  if (showCosts) return product;
  return {
    ...product,
    purchaseCost: null,
    costHistory: [],
    variants: product.variants.map((variant) => ({ ...variant, purchaseCost: null })),
  };
}

export function costVisible(user: Actor): boolean {
  return requiresCostVisibility(user);
}

export async function getProductDetail(id: string, user: Actor): Promise<ProductDetail> {
  const product = await prisma.product.findUnique({ where: { id }, select: productSelect });
  if (!product) throw new NotFoundError('Product');
  return redactCosts(product, requiresCostVisibility(user));
}

export async function buildVariantLabel(
  tx: Tx | typeof prisma,
  attributeValueIds: string[],
): Promise<{ label: string; map: Record<string, string> }> {
  if (attributeValueIds.length === 0) return { label: DEFAULT_VARIANT_LABEL, map: {} };
  const values = await prisma.attributeValue.findMany({
    where: { id: { in: attributeValueIds } },
    select: { id: true, value: true, attributeId: true },
  });
  const map = Object.fromEntries(values.map((value) => [value.attributeId, value.id]));
  const label = values.map((value) => value.value).join(' / ') || DEFAULT_VARIANT_LABEL;
  return { label, map };
}

export async function createProduct(user: SessionUser, input: CreateProductInput): Promise<{ id: string }> {
  const showCosts = requiresCostVisibility(user);
  if (!showCosts && (input.purchaseCost ?? null) !== null) {
    throw new DomainError('You do not have permission to set purchase cost.', 'FORBIDDEN');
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

      const product = await tx.product.create({
        data: {
          title: input.title,
          slug,
          baseSku: input.baseSku,
          productType: input.productType,
          categoryId: input.categoryId,
          brandId: input.brandId || null,
          description: input.description,
          sellingPrice: new Prisma.Decimal(input.sellingPrice),
          discountPrice: decOrNull(input.discountPrice),
          purchaseCost: showCosts ? decOrNull(input.purchaseCost) : null,
          lowStockThreshold: input.lowStockThreshold ?? null,
          isFeatured: input.isFeatured,
          primaryImage: input.primaryImage || input.images[0]?.url || null,
          seoTitle: input.seoTitle,
          seoDescription: input.seoDescription,
        },
        select: { id: true, title: true, baseSku: true, productType: true },
      });

      if (input.images.length > 0) {
        await tx.productImage.createMany({
          data: input.images.map((image, index) => ({ productId: product.id, url: image.url, alt: image.alt ?? null, position: index })),
        });
      }

      // Attribute axes for variant products
      const productAttributeRows = new Map<string, string>();
      for (const attribute of attributes) {
        const row = await tx.productAttribute.create({ data: { productId: product.id, attributeId: attribute.id }, select: { id: true } });
        productAttributeRows.set(attribute.id, row.id);
        /*
         * The axis' allowed values become rows on the product attribute. They
         * are what an attribute-level photo hangs off, so creating them here
         * means a newly added axis can carry a picture immediately.
         */
        if (attribute.values.length > 0) {
          await tx.productAttributeValue.createMany({
            data: attribute.values.map((value) => ({ productAttributeId: row.id, attributeValueId: value.id })),
          });
        }
      }
      // Axis photos are stored on those rows, so they are inherited from now on.
      await applyAttributeImages(tx, product.id, input.attributeImages ?? []);

      if (input.productType === 'REGULAR') {
        const barcode = await nextSellableBarcode(tx);
        await tx.stockItem.create({
          data: {
            sku: input.baseSku,
            barcode,
            productId: product.id,
            title: input.title,
            variantLabel: null,
            listPrice: new Prisma.Decimal(input.sellingPrice),
            sellingPrice: new Prisma.Decimal(input.sellingPrice),
            discountPrice: decOrNull(input.discountPrice),
            imageUrl: input.primaryImage || input.images[0]?.url || null,
            lowStockThreshold: input.lowStockThreshold ?? null,
          },
        });
      } else {
        if (input.variants.length > MAX_VARIANTS_PER_PRODUCT) throw new ValidationError(`A product may not exceed ${MAX_VARIANTS_PER_PRODUCT} variants.`);
        // A variant product with no attribute axes always owns one Default variant.
        const variantInputs = input.variants.length > 0
          ? input.variants
          : [{ id: undefined, sku: input.baseSku, label: DEFAULT_VARIANT_LABEL, attributeValueIds: {}, sellingPrice: input.sellingPrice, purchaseCost: input.purchaseCost ?? null, isActive: true }];
        const seen = new Set<string>();
        for (const [index, variantInput] of variantInputs.entries()) {
          const valueIds = Object.values(variantInput.attributeValueIds ?? {});
          const signature = valueIds.slice().sort().join('|');
          if (seen.has(signature)) throw new ValidationError('Duplicate variant combination detected.', { variants: ['Duplicate variant combination detected'] });
          seen.add(signature);

          const resolved = await resolveVariantValues(tx, variantInput.attributeValueIds ?? {}, productAttributeRows);
          const label = attributeIds.length === 0 ? DEFAULT_VARIANT_LABEL : resolved.label;
          const barcode = await nextSellableBarcode(tx);
          const variant = await tx.productVariant.create({
            data: {
              productId: product.id,
              sku: variantInput.sku,
              barcode,
              label,
              sellingPrice: decOrNull(variantInput.sellingPrice),
              discountPrice: decOrNull(input.discountPrice),
              purchaseCost: showCosts ? decOrNull(variantInput.purchaseCost) : null,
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
            input.primaryImage || input.images[0]?.url || null,
            variantInput.imageUrl,
          );
          await tx.stockItem.create({
            data: {
              sku: variantInput.sku,
              barcode,
              productId: product.id,
              variantId: variant.id,
              title: input.title,
              variantLabel: label === DEFAULT_VARIANT_LABEL ? null : label,
              listPrice: new Prisma.Decimal(input.sellingPrice),
              sellingPrice: new Prisma.Decimal(variantInput.sellingPrice ?? String(input.sellingPrice)),
              discountPrice: decOrNull(input.discountPrice),
              // The stock item carries the picture a document would print, so it
              // follows the same variant -> attribute -> product order as the UI.
              imageUrl: inheritedImage,
              lowStockThreshold: input.lowStockThreshold ?? null,
            },
          });
        }
      }

      // Initial cost history for every stock item that has a cost
      const stockItems = await tx.stockItem.findMany({
        where: { productId: product.id },
        select: { id: true, variantId: true, variant: { select: { purchaseCost: true } } },
      });
      for (const stockItem of stockItems) {
        const cost = stockItem.variant ? stockItem.variant.purchaseCost : decOrNull(input.purchaseCost);
        if (cost !== null) {
          await tx.purchaseCostHistory.create({
            data: {
              stockItemId: stockItem.id,
              productId: product.id,
              variantId: stockItem.variantId,
              source: 'INITIAL',
              previousCost: null,
              newCost: cost,
              reason: 'Initial product cost',
              changedById: user.id,
            },
          });
        }
      }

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
          if (!isBarcodeUniqueConflict(e) || attempt === 4) throw e;
          // Barcode collision (rare race) — sequence advanced; retry with a fresh allocation.
        }
      }
      throw lastBarcodeError;
    })();
    return result;
  } catch (error) {
    throw translateProductError(error, input.baseSku);
  }
}


/**
 * Stores the per-attribute-value photos the form sent.
 *
 * The payload is a flat list of (attribute, value, imageUrl) — including entries
 * whose image was cleared, which must write null rather than being skipped, or a
 * removed photo would silently come back on the next save.
 */
async function applyAttributeImages(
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
 * Brings a product's attribute axes in line with the form: adds newly selected
 * attributes (with their allowed values), removes deselected ones, and stores
 * every attribute photo that was sent.
 *
 * Removing an axis cascades to its value rows and any photo hanging off them,
 * which is correct — an attribute the product no longer varies by cannot affect
 * a variant image.
 */
async function syncProductAttributes(
  tx: Tx,
  productId: string,
  attributeIds: string[],
  attributeImages: NonNullable<UpdateProductInput['attributeImages']>,
): Promise<void> {
  const existing = await tx.productAttribute.findMany({
    where: { productId },
    select: { id: true, attributeId: true },
  });
  const keep = new Set(attributeIds);
  const toRemove = existing.filter((row) => !keep.has(row.attributeId));
  if (toRemove.length > 0) {
    await tx.productAttribute.deleteMany({ where: { id: { in: toRemove.map((row) => row.id) } } });
  }
  const already = new Set(existing.map((row) => row.attributeId));
  const toAdd = attributeIds.filter((id) => !already.has(id));
  if (toAdd.length > 0) {
    const definitions = await tx.attribute.findMany({
      where: { id: { in: toAdd }, isActive: true },
      select: { id: true, values: { where: { isActive: true }, select: { id: true } } },
    });
    for (const definition of definitions) {
      const row = await tx.productAttribute.create({
        data: { productId, attributeId: definition.id },
        select: { id: true },
      });
      if (definition.values.length > 0) {
        await tx.productAttributeValue.createMany({
          data: definition.values.map((value) => ({ productAttributeId: row.id, attributeValueId: value.id })),
        });
      }
    }
  }
  await applyAttributeImages(tx, productId, attributeImages);
}


/** attributeValueId -> stored photo, for the values a variant is made of. */
async function attributeImageLookup(
  tx: Tx,
  productId: string,
  rows: ReadonlyArray<{ attributeValueId: string }>,
): Promise<Map<string, string | null>> {
  if (rows.length === 0) return new Map();
  const stored = await tx.productAttributeValue.findMany({
    where: { productAttribute: { productId }, attributeValueId: { in: rows.map((row) => row.attributeValueId) } },
    select: { attributeValueId: true, imageUrl: true },
  });
  return new Map(stored.map((row) => [row.attributeValueId, row.imageUrl]));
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
  const attributeImages =
    attributeValueIds.length > 0
      ? await tx.productAttributeValue.findMany({
          where: { productAttribute: { productId }, attributeValueId: { in: [...attributeValueIds] } },
          select: { attributeValueId: true, imageUrl: true },
        })
      : [];
  const lookup = new Map(attributeImages.map((row) => [row.attributeValueId, row.imageUrl]));
  return resolveVariantImage({ variantImage, attributeValueIds, attributeImages: lookup, productImage });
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

export async function updateProduct(user: SessionUser, input: UpdateProductInput): Promise<{ id: string }> {
  const showCosts = requiresCostVisibility(user);
  try {
    await (async () => {
      let lastBarcodeError: unknown;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          return await withTransaction(async (tx) => {
      const current = await tx.product.findUnique({
        where: { id: input.productId },
        select: {
          id: true,
          version: true,
          productType: true,
          title: true,
          slug: true,
          status: true,
          purchaseCost: true,
          variants: { select: { id: true, sku: true, purchaseCost: true } },
          stockItems: { select: { id: true, variantId: true, imageUrl: true } },
        },
      });
      if (!current) throw new NotFoundError('Product');
      if (current.version !== input.expectedVersion) throw new VersionConflictError('product');
      if (current.productType !== input.productType) throw new DomainError('Product type cannot be changed after creation.', 'TYPE_IMMUTABLE');

      const category = await tx.category.findUnique({ where: { id: input.categoryId }, select: { id: true, isActive: true } });
      if (!category || !category.isActive) throw new ValidationError('Choose an active category.', { categoryId: ['Choose an active category'] });

      const nextSlug =
        input.slug && input.slug !== current.slug ? await uniqueSlug(tx, slugifyProductTitle(input.slug)) : undefined;
      await tx.product.update({
        where: { id: current.id },
        data: {
          title: input.title,
          ...(nextSlug ? { slug: nextSlug } : {}),
          categoryId: input.categoryId,
          brandId: input.brandId || null,
          description: input.description,
          sellingPrice: new Prisma.Decimal(input.sellingPrice),
          discountPrice: decOrNull(input.discountPrice),
          purchaseCost: showCosts ? decOrNull(input.purchaseCost) : current.purchaseCost,
          lowStockThreshold: input.lowStockThreshold ?? null,
          isFeatured: input.isFeatured,
          primaryImage: input.primaryImage || input.images[0]?.url || null,
          seoTitle: input.seoTitle,
          seoDescription: input.seoDescription,
          version: { increment: 1 },
        },
      });

      // Images are replaced wholesale (positions are recomputed).
      await tx.productImage.deleteMany({ where: { productId: current.id } });
      if (input.images.length > 0) {
        await tx.productImage.createMany({
          data: input.images.map((image, index) => ({ productId: current.id, url: image.url, alt: image.alt ?? null, position: index })),
        });
      }

      /*
       * Attribute axes are synced before the variants, because a variant is only
       * valid if its attribute rows exist. Creating them here (and dropping axes
       * that were removed) also gives attribute-level photos somewhere to live.
       */
      if (input.productType === 'VARIANT') {
        await syncProductAttributes(tx, current.id, input.attributeIds, input.attributeImages ?? []);
      }

      if (current.productType === 'REGULAR') {
        const stockItemId = current.stockItems[0]?.id;
        if (!stockItemId) throw new DomainError('This regular product is missing its stock item. Contact an administrator.', 'DATA_INTEGRITY');
        const previousCost = current.stockItems[0] ? current.purchaseCost : null;
        await tx.stockItem.update({
          where: { id: stockItemId },
          data: {
            title: input.title,
            sku: input.baseSku,
            listPrice: new Prisma.Decimal(input.sellingPrice),
            sellingPrice: new Prisma.Decimal(input.sellingPrice),
            discountPrice: decOrNull(input.discountPrice),
            imageUrl: input.primaryImage || input.images[0]?.url || current.stockItems[0]?.imageUrl || null,
            lowStockThreshold: input.lowStockThreshold ?? null,
          },
        });
        if (showCosts) {
          await recordCostChange(tx, {
            stockItemId,
            productId: current.id,
            variantId: null,
            previousCost,
            nextCost: decOrNull(input.purchaseCost),
            userId: user.id,
            reason: 'Product cost updated on edit',
          });
        }
      } else {
        await syncVariants(tx, current.id, input.variants, showCosts, user.id, input.attributeIds);
      }

      await recordActivity(tx, user, {
        module: 'products',
        action: 'PRODUCT_UPDATED',
        entityType: 'Product',
        entityId: current.id,
        entityRef: input.baseSku,
        beforeData: { title: current.title },
        afterData: { title: input.title, variants: input.variants.length },
      });
    });
        } catch (e) {
          lastBarcodeError = e;
          if (!isBarcodeUniqueConflict(e) || attempt === 4) throw e;
        }
      }
      throw lastBarcodeError;
    })();
    return { id: input.productId };
  } catch (error) {
    throw translateProductError(error, input.baseSku);
  }
}

/**
 * Reconciles variant rows for a variant product.
 *
 * Existing variants are matched by id so their stock item identity, balances and
 * order history are untouched. Variants omitted from the payload are deactivated
 * when they have movement history, and deleted when they never traded.
 */
async function syncVariants(
  tx: Tx,
  productId: string,
  variants: UpdateProductInput['variants'],
  showCosts: boolean,
  userId: string,
  attributeIds: string[],
) {
  const existing = await tx.productVariant.findMany({
    where: { productId },
    select: {
      id: true,
      sku: true,
      barcode: true,
      purchaseCost: true,
      stockItem: {
        select: {
          id: true,
          barcode: true,
          imageUrl: true,
          _count: { select: { movements: true, orderLines: true, purchaseLines: true, transferLines: true } },
          stockBalances: { select: { onHand: true, reserved: true, damaged: true, pendingInspection: true } },
        },
      },
    },
  });
  const keep = new Set(variants.map((variant) => variant.id).filter(Boolean) as string[]);
  const attributeRows = new Map<string, string>();
  if (attributeIds.length > 0) {
    const rows = await tx.productAttribute.findMany({
      where: { productId, attributeId: { in: attributeIds } },
      orderBy: [{ attribute: { position: 'asc' } }, { attributeId: 'asc' }],
      select: { id: true, attributeId: true },
    });
    for (const row of rows) attributeRows.set(row.attributeId, row.id);
  }
  const product = await tx.product.findUniqueOrThrow({ where: { id: productId }, select: { title: true, sellingPrice: true, discountPrice: true, primaryImage: true } });

  for (const [index, inputVariant] of variants.entries()) {
    if (inputVariant.id) {
      const current = existing.find((variant) => variant.id === inputVariant.id);
      if (!current) throw new ValidationError('Variant not found on this product.', { variants: ['Variant not found'] });
      const resolvedRows = await resolveVariantValueRows(tx, inputVariant.attributeValueIds ?? {}, attributeRows);
      const label = resolvedRows.length ? (await labelsForValues(tx, resolvedRows)).join(' / ') : DEFAULT_VARIANT_LABEL;
      await tx.productVariant.update({
        where: { id: current.id },
        data: {
          sku: inputVariant.sku,
          label,
          sellingPrice: decOrNull(inputVariant.sellingPrice),
          purchaseCost: showCosts ? decOrNull(inputVariant.purchaseCost) : current.purchaseCost,
          imageUrl: inputVariant.imageUrl || null,
          isActive: inputVariant.isActive,
          position: index,
        },
      });
      await tx.productVariantAttribute.deleteMany({ where: { variantId: current.id } });
      for (const row of resolvedRows) {
        await tx.productVariantAttribute.create({ data: { variantId: current.id, attributeId: row.attributeId, attributeValueId: row.attributeValueId } });
      }
      // Re-derive the image on every save so that changing an attribute photo
      // updates the variants that inherit it, without touching their own photos.
      const resolvedImage = resolveVariantImage({
        variantImage: inputVariant.imageUrl,
        attributeValueIds: resolvedRows.map((row) => row.attributeValueId),
        attributeImages: await attributeImageLookup(tx, productId, resolvedRows),
        productImage: product.primaryImage,
      });
      if (current.stockItem) {
        // Barcode is immutable after generation. Backfill only when missing.
        const existingBarcode = current.barcode ?? current.stockItem.barcode ?? null;
        const ensuredBarcode = existingBarcode ?? (await nextSellableBarcode(tx));
        if (!current.barcode) {
          await tx.productVariant.update({ where: { id: current.id }, data: { barcode: ensuredBarcode } });
        }
        await tx.stockItem.update({
          where: { id: current.stockItem.id },
          data: {
            sku: inputVariant.sku,
            ...(!current.stockItem.barcode ? { barcode: ensuredBarcode } : {}),
            title: product.title,
            variantLabel: label === DEFAULT_VARIANT_LABEL ? null : label,
            listPrice: product.sellingPrice,
            sellingPrice: decOrNull(inputVariant.sellingPrice) ?? product.sellingPrice,
            imageUrl: resolvedImage ?? current.stockItem.imageUrl ?? null,
          },
        });
        if (showCosts) {
          await recordCostChange(tx, {
            stockItemId: current.stockItem.id,
            productId,
            variantId: current.id,
            previousCost: current.purchaseCost,
            nextCost: decOrNull(inputVariant.purchaseCost),
            userId,
            reason: 'Variant cost updated on edit',
          });
        }
      } else {
        const barcode = current.barcode ?? (await nextSellableBarcode(tx));
        if (!current.barcode) {
          await tx.productVariant.update({ where: { id: current.id }, data: { barcode } });
        }
        const created = await tx.stockItem.create({
          data: {
            sku: inputVariant.sku,
            barcode,
            productId,
            variantId: current.id,
            title: product.title,
            variantLabel: label === DEFAULT_VARIANT_LABEL ? null : label,
            listPrice: product.sellingPrice,
            sellingPrice: decOrNull(inputVariant.sellingPrice) ?? product.sellingPrice,
            imageUrl: resolvedImage,
          },
          select: { id: true },
        });
        if (showCosts && inputVariant.purchaseCost) {
          await recordCostChange(tx, {
            stockItemId: created.id,
            productId,
            variantId: current.id,
            previousCost: null,
            nextCost: decOrNull(inputVariant.purchaseCost),
            userId,
            reason: 'Variant cost set on edit',
          });
        }
      }
    } else {
      // New variant added to an existing product
      const resolvedRows = await resolveVariantValueRows(tx, inputVariant.attributeValueIds ?? {}, attributeRows);
      const label = resolvedRows.length ? (await labelsForValues(tx, resolvedRows)).join(' / ') : DEFAULT_VARIANT_LABEL;
      const barcode = await nextSellableBarcode(tx);
      const created = await tx.productVariant.create({
        data: {
          productId,
          sku: inputVariant.sku,
          barcode,
          label,
          sellingPrice: decOrNull(inputVariant.sellingPrice),
          purchaseCost: showCosts ? decOrNull(inputVariant.purchaseCost) : null,
          imageUrl: inputVariant.imageUrl || null,
          isActive: inputVariant.isActive,
          position: index,
        },
        select: { id: true },
      });
      for (const row of resolvedRows) {
        await tx.productVariantAttribute.create({ data: { variantId: created.id, attributeId: row.attributeId, attributeValueId: row.attributeValueId } });
      }
      await tx.stockItem.create({
        data: {
          sku: inputVariant.sku,
          barcode,
          productId,
          variantId: created.id,
          title: product.title,
          variantLabel: label === DEFAULT_VARIANT_LABEL ? null : label,
          listPrice: product.sellingPrice,
          sellingPrice: decOrNull(inputVariant.sellingPrice) ?? product.sellingPrice,
          imageUrl: resolveVariantImage({
            variantImage: inputVariant.imageUrl,
            attributeValueIds: resolvedRows.map((row) => row.attributeValueId),
            attributeImages: await attributeImageLookup(tx, productId, resolvedRows),
            productImage: product.primaryImage,
          }),
        },
      });
    }
  }

  // Remove variants that are no longer in the payload.
  for (const variant of existing) {
    if (keep.has(variant.id)) continue;
    const stock = variant.stockItem;
    const hasHistory =
      (stock?._count.movements ?? 0) > 0 ||
      (stock?._count.orderLines ?? 0) > 0 ||
      (stock?._count.purchaseLines ?? 0) > 0 ||
      (stock?._count.transferLines ?? 0) > 0;
    const hasStock = (stock?.stockBalances ?? []).some(
      (balance) => balance.onHand !== 0 || balance.reserved !== 0 || balance.damaged !== 0 || balance.pendingInspection !== 0,
    );
    if (hasHistory || hasStock) {
      await tx.productVariant.update({ where: { id: variant.id }, data: { isActive: false } });
      if (stock) await tx.stockItem.update({ where: { id: stock.id }, data: { isActive: false } });
    } else {
      // Never traded: drop the stock item first (the FK points variant -> none,
      // but StockItem references the variant), then the variant itself.
      await tx.productVariantAttribute.deleteMany({ where: { variantId: variant.id } });
      if (stock) {
        await tx.inventoryMovement.deleteMany({ where: { stockItemId: stock.id } });
        await tx.inventoryStockBalance.deleteMany({ where: { stockItemId: stock.id } });
        await tx.purchaseCostHistory.deleteMany({ where: { stockItemId: stock.id } });
        await tx.stockItem.delete({ where: { id: stock.id } });
      }
      await tx.productVariant.delete({ where: { id: variant.id } });
    }
  }
}

async function resolveVariantValueRows(tx: Tx, attributeValueIds: Record<string, string>, attributeRows: Map<string, string>) {
  const rows: Array<{ attributeId: string; attributeValueId: string }> = [];
  const attributeOrder = new Map([...attributeRows.keys()].map((attributeId, index) => [attributeId, index]));
  const entries = Object.entries(attributeValueIds).sort(
    ([left], [right]) => (attributeOrder.get(left) ?? Number.MAX_SAFE_INTEGER) - (attributeOrder.get(right) ?? Number.MAX_SAFE_INTEGER),
  );
  for (const [attributeId, valueId] of entries) {
    if (attributeRows.size > 0 && !attributeRows.has(attributeId)) continue;
    const value = await tx.attributeValue.findFirst({ where: { id: valueId, attributeId, isActive: true }, select: { id: true } });
    if (!value) throw new ValidationError('Variant attribute value is invalid.');
    rows.push({ attributeId, attributeValueId: value.id });
  }
  return rows;
}

async function labelsForValues(tx: Tx, rows: Array<{ attributeValueId: string }>): Promise<string[]> {
  const values = await tx.attributeValue.findMany({
    where: { id: { in: rows.map((row) => row.attributeValueId) } },
    select: { id: true, value: true },
  });
  return rows.map((row) => values.find((value) => value.id === row.attributeValueId)?.value ?? '');
}

async function recordCostChange(
  tx: Tx,
  params: {
    stockItemId: string;
    productId: string;
    variantId: string | null;
    previousCost: Prisma.Decimal | null;
    nextCost: Prisma.Decimal | null;
    userId: string;
    reason: string;
  },
) {
  const previous = params.previousCost ? new Prisma.Decimal(params.previousCost) : null;
  const changed = (previous === null) !== (params.nextCost === null) || (previous !== null && params.nextCost !== null && !previous.equals(params.nextCost));
  if (!changed) return;
  if (params.variantId) await tx.productVariant.update({ where: { id: params.variantId }, data: { purchaseCost: params.nextCost } });
  await tx.purchaseCostHistory.create({
    data: {
      stockItemId: params.stockItemId,
      productId: params.productId,
      variantId: params.variantId,
      source: 'MANUAL',
      previousCost: previous,
      newCost: params.nextCost,
      reason: params.reason,
      changedById: params.userId,
    },
  });
}

async function uniqueSlug(tx: Tx, base: string): Promise<string> {
  let candidate = base;
  let counter = 1;
  for (;;) {
    const existing = await tx.product.findUnique({ where: { slug: candidate }, select: { id: true } });
    if (!existing) return candidate;
    counter += 1;
    candidate = `${base}-${counter}`;
  }
}

function translateProductError(error: unknown, sku: string): Error {
  if (isUniqueConstraintError(error)) {
    return new ConflictError(`The SKU "${sku}" (or a variant SKU) is already used by another product.`);
  }
  return error instanceof Error ? error : new Error('Unknown error');
}

/** Manually set the purchase cost of a stock item, recording immutable history. */
export async function setPurchaseCost(
  user: SessionUser,
  input: { productId: string; stockItemId?: string; cost: string | null; reason: string },
): Promise<void> {
  if (!requiresCostVisibility(user)) throw new DomainError('You do not have permission to change purchase cost.', 'FORBIDDEN');
  await withTransaction(async (tx) => {
    const stockItem = await tx.stockItem.findFirst({
      where: { productId: input.productId, ...(input.stockItemId ? { id: input.stockItemId } : {}) },
      orderBy: { createdAt: 'asc' },
      select: { id: true, variantId: true, variant: { select: { purchaseCost: true } }, product: { select: { purchaseCost: true } } },
    });
    if (!stockItem) throw new NotFoundError('Stock item');
    const previous = stockItem.variantId ? stockItem.variant?.purchaseCost ?? null : stockItem.product.purchaseCost;
    const next = input.cost === null || input.cost === '' ? null : new Prisma.Decimal(input.cost);
    await tx.purchaseCostHistory.create({
      data: {
        stockItemId: stockItem.id,
        productId: input.productId,
        variantId: stockItem.variantId,
        source: 'MANUAL',
        previousCost: previous,
        newCost: next,
        reason: input.reason,
        changedById: user.id,
      },
    });
    if (stockItem.variantId) {
      await tx.productVariant.update({ where: { id: stockItem.variantId }, data: { purchaseCost: next } });
    } else {
      await tx.product.update({ where: { id: input.productId }, data: { purchaseCost: next } });
    }
    await recordActivity(tx, user, {
      module: 'products',
      action: 'PURCHASE_COST_CHANGED',
      entityType: 'Product',
      entityId: input.productId,
      beforeData: { cost: previous?.toString() ?? null },
      afterData: { cost: next?.toString() ?? null },
      reason: input.reason,
    });
  });
}

/** Archives a product so it disappears from pickers while history stays intact. */
export async function archiveProduct(user: SessionUser, productId: string, reason: string): Promise<void> {
  await withTransaction(async (tx) => {
    const product = await tx.product.findUnique({ where: { id: productId }, select: { id: true, status: true, title: true } });
    if (!product) throw new NotFoundError('Product');
    if (product.status === 'ARCHIVED') return;
    await tx.product.update({ where: { id: productId }, data: { status: 'ARCHIVED', archivedAt: new Date(), version: { increment: 1 } } });
    await tx.stockItem.updateMany({ where: { productId }, data: { isActive: false } });
    await recordActivity(tx, user, {
      module: 'products',
      action: 'PRODUCT_ARCHIVED',
      entityType: 'Product',
      entityId: productId,
      entityRef: product.title,
      reason,
    });
  });
}

export async function restoreProduct(user: SessionUser, productId: string): Promise<void> {
  await withTransaction(async (tx) => {
    const product = await tx.product.findUnique({ where: { id: productId }, select: { id: true, status: true, title: true } });
    if (!product) throw new NotFoundError('Product');
    await tx.product.update({ where: { id: productId }, data: { status: 'ACTIVE', archivedAt: null, version: { increment: 1 } } });
    await tx.stockItem.updateMany({ where: { productId }, data: { isActive: true } });
    await tx.productVariant.updateMany({ where: { productId }, data: { isActive: true } });
    await recordActivity(tx, user, {
      module: 'products',
      action: 'PRODUCT_RESTORED',
      entityType: 'Product',
      entityId: productId,
      entityRef: product.title,
    });
  });
}

export { recordIdempotencyResult };
