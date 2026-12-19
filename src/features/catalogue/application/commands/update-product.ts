import 'server-only';
import { Prisma } from '@prisma/client';
import { type Tx } from '@/lib/db';
import { CACHE_DOMAINS, invalidateCacheDomainsAfterCommit } from '@/lib/cache';
import { resolveVariantImage } from '@/features/catalogue/domain/image-inheritance';
import { slugifyProductTitle } from '@/features/catalogue/domain/slug';
import { withTransaction } from '@/lib/db-utils';
import { isBarcodeUniqueConflict } from '@/lib/barcode';
import { DomainError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { decOrNull } from '@/lib/money';
import { DEFAULT_VARIANT_LABEL } from '@/features/catalogue/domain/constants';
import type { UpdateProductInput } from '@/features/catalogue/schemas/catalogue.schema';
import type { SessionUser } from '@/lib/auth/session';
import { applyAttributeImages, nextSellableBarcode, translateProductError, uniqueSlug } from './create-product';
import { requiresCostVisibility } from '../../domain/policies/cost-visibility.policy';

export async function updateProduct(user: SessionUser, input: UpdateProductInput): Promise<{ id: string }> {
  const showCosts = requiresCostVisibility(user);
  if (!showCosts && input.variants.some((variant) => (variant.cost ?? null) !== null)) {
    throw new DomainError('You do not have permission to set the unit cost.', 'FORBIDDEN');
  }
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
          variants: { select: { id: true, sku: true, cost: true } },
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
    await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
    return { id: input.productId };
  } catch (error) {
    throw translateProductError(error, input.baseSku);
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
      cost: true,
      stockItem: {
        select: {
          id: true,
          barcode: true,
          imageUrl: true,
          _count: { select: { movements: true, orderLines: true, purchaseLines: true, transferLines: true } },
          balances: { select: { bucket: true, quantity: true } },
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
          cost: showCosts ? decOrNull(inputVariant.cost) : current.cost,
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
      } else {
        const barcode = current.barcode ?? (await nextSellableBarcode(tx));
        if (!current.barcode) {
          await tx.productVariant.update({ where: { id: current.id }, data: { barcode } });
        }
        await tx.stockItem.create({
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
          cost: showCosts ? decOrNull(inputVariant.cost) : null,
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
    const hasStock = (stock?.balances ?? []).some((balance) => balance.quantity !== 0);
    if (hasHistory || hasStock) {
      await tx.productVariant.update({ where: { id: variant.id }, data: { isActive: false } });
      if (stock) await tx.stockItem.update({ where: { id: stock.id }, data: { isActive: false } });
    } else {
      // Never traded: drop the stock item first (the FK points variant -> none,
      // but StockItem references the variant), then the variant itself.
      await tx.productVariantAttribute.deleteMany({ where: { variantId: variant.id } });
      if (stock) {
        // This branch is reserved for variants with no ledger history. Movement
        // rows are immutable; never delete one as part of catalogue cleanup.
        await tx.inventoryBalance.deleteMany({ where: { stockItemId: stock.id } });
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
