import 'server-only';

import { Prisma } from '@prisma/client';
import { type Tx } from '@/lib/db';
import { DomainError, ValidationError } from '@/lib/errors';
import { decOrNull } from '@/lib/money';
import { DEFAULT_VARIANT_LABEL } from '@/features/catalogue/domain/constants';
import type { UpdateProductInput } from '@/features/catalogue/schemas/catalogue.schema';
import type { VariantInput } from '@/features/catalogue/schemas/catalogue.schema';
import { syncStockItemProjections } from '../pricing-sync';
import { nextSellableBarcode, resolveSellableBarcode } from './create-product';
import { applyAttributeImages } from './create-product';
import { assertValidEan13, claimSellableBarcode, isBarcodeAvailable } from '@/lib/barcode';

/**
 * Reconciles the variant rows and their stock items of one product.
 *
 * Prices are *not* written onto the stock item here: after the variant rows are
 * saved, {@link syncStockItemProjections} derives list/selling/discount price and
 * the inherited image from the product and variant rows. One writer, one rule.
 *
 * Costs are different. `StockItem.currentCost` is authoritative and hand-set, so
 * it is only written when the caller may edit costs; otherwise the stored value
 * survives a save untouched.
 */
export async function syncVariants(
  tx: Tx,
  options: {
    productId: string;
    variants: VariantInput[];
    attributeIds: string[];
    mayEditCosts: boolean;
  },
): Promise<void> {
  const { productId, variants, attributeIds, mayEditCosts } = options;
  const existing = await tx.productVariant.findMany({
    where: { productId },
    select: {
      id: true,
      barcode: true,
      hiddenAt: true,
      attributes: { select: { attributeId: true, attributeValueId: true } },
      stockItem: {
        select: {
          id: true,
          barcode: true,
          _count: { select: { movements: true, orderLines: true, purchaseLines: true, transferLines: true } },
          balances: { select: { bucket: true, quantity: true } },
        },
      },
    },
  });
  const keep = new Set(variants.map((variant) => variant.id).filter(Boolean) as string[]);

  /*
   * Combination identity/signatures of every existing variant, including
   * hidden ones. Regeneration and forged payloads are checked against ALL of
   * them — a hidden combination must never be recreated as a new variant with
   * a new identity or barcode.
   */
  const signatureOf = (values: Array<{ attributeId: string; attributeValueId: string }>) =>
    values
      .map((entry) => `${entry.attributeId}:${entry.attributeValueId}`)
      .sort()
      .join('|');
  const existingBySignature = new Map(existing.map((variant) => [signatureOf(variant.attributes), variant] as const));

  const attributeRows = new Map<string, string>();
  if (attributeIds.length > 0) {
    const rows = await tx.productAttribute.findMany({
      where: { productId, attributeId: { in: attributeIds } },
      orderBy: [{ imagePriority: 'asc' }, { attributeId: 'asc' }],
      select: { id: true, attributeId: true },
    });
    for (const row of rows) attributeRows.set(row.attributeId, row.id);
  }
  const product = await tx.product.findUniqueOrThrow({
    where: { id: productId },
    select: { title: true, sellingPrice: true, discountPrice: true },
  });

  const touched: string[] = [];

  for (const [index, inputVariant] of variants.entries()) {
    const resolvedRows = await resolveVariantValueRows(tx, inputVariant.attributeValueIds ?? {}, attributeRows);
    const label = resolvedRows.length ? (await labelsForValues(tx, resolvedRows)).join(' / ') : DEFAULT_VARIANT_LABEL;
    const pricing = {
      sellingPrice: decOrNull(inputVariant.sellingPrice),
      discountPrice: inputVariant.discountDisabled ? null : decOrNull(inputVariant.discountPrice),
      discountDisabled: inputVariant.discountDisabled,
      lowStockThreshold: inputVariant.lowStockThreshold ?? null,
      imageUrl: inputVariant.imageUrl?.trim() || null,
      isActive: inputVariant.isActive,
      position: index,
    };

    if (inputVariant.id) {
      const current = existing.find((variant) => variant.id === inputVariant.id);
      if (!current) throw new ValidationError('Variant not found on this product.', { variants: ['Variant not found'] });

      /*
       * Barcode resolution for an EXISTING variant:
       *  - a submitted barcode equal to the current one (or absent) keeps the
       *    stored value untouched — clearing the field never erases or
       *    regenerates an assigned barcode;
       *  - a DIFFERENT submitted value is an explicit replacement: validated
       *    (format + uniqueness excluding this variant and its own stock item)
       *    and written to BOTH the variant and its stock item in this
       *    transaction, so the pair can never diverge;
       *  - a missing barcode is backfilled with a fresh allocation, as before.
       */
      const submitted = inputVariant.barcode?.trim() ?? '';
      const stored = current.barcode ?? current.stockItem?.barcode ?? null;
      let effectiveBarcode: string;
      if (submitted && submitted !== stored) {
        try {
          assertValidEan13(submitted);
        } catch (error) {
          throw new ValidationError(error instanceof Error ? error.message : 'The replacement barcode is not a valid EAN-13.', {
            variants: [error instanceof Error ? error.message : 'The replacement barcode is not a valid EAN-13.'],
          });
        }
        if (!(await isBarcodeAvailable(tx, submitted, current.stockItem?.id))) {
          throw new ValidationError(`The barcode ${submitted} is already used by another item.`, {
            variants: ['That barcode is already used by another item.'],
          });
        }
        effectiveBarcode = submitted;
      } else if (stored) {
        effectiveBarcode = stored;
      } else {
        effectiveBarcode = await nextSellableBarcode(tx);
      }

      // A hidden variant appearing in the payload is an explicit restore: same
      // identity, same barcode, visible again. It can never bypass identity
      // protection — it reuses the existing row rather than creating one.
      const restoring = current.hiddenAt !== null;

      await tx.productVariant.update({
        where: { id: current.id },
        data: {
          sku: inputVariant.sku,
          label,
          ...pricing,
          ...(effectiveBarcode !== stored ? { barcode: effectiveBarcode } : {}),
          ...(restoring ? { hiddenAt: null } : {}),
        },
      });
      await tx.productVariantAttribute.deleteMany({ where: { variantId: current.id } });
      for (const row of resolvedRows) {
        await tx.productVariantAttribute.create({
          data: { variantId: current.id, attributeId: row.attributeId, attributeValueId: row.attributeValueId },
        });
      }
      touched.push(current.id);

      if (current.stockItem) {
        await tx.stockItem.update({
          where: { id: current.stockItem.id },
          data: {
            sku: inputVariant.sku,
            // Keep the pair identical, whatever resolution applied above.
            barcode: effectiveBarcode,
            title: product.title,
            variantLabel: label === DEFAULT_VARIANT_LABEL ? null : label,
            lowStockThreshold: pricing.lowStockThreshold,
            isActive: pricing.isActive,
            ...(mayEditCosts ? { currentCost: decOrNull(inputVariant.cost) } : {}),
          },
        });
        await claimSellableBarcode(tx, effectiveBarcode, current.stockItem.id, submitted && submitted !== stored ? 'MANUAL' : 'AUTO');
      } else {
        await tx.stockItem.create({
          data: {
            sku: inputVariant.sku,
            barcode: effectiveBarcode,
            productId,
            variantId: current.id,
            title: product.title,
            variantLabel: label === DEFAULT_VARIANT_LABEL ? null : label,
            listPrice: product.sellingPrice,
            sellingPrice: product.sellingPrice,
            discountPrice: null,
            lowStockThreshold: pricing.lowStockThreshold,
            currentCost: mayEditCosts ? decOrNull(inputVariant.cost) : null,
          },
          select: { id: true },
        }).then(async (item) => {
          await claimSellableBarcode(tx, effectiveBarcode, item.id, submitted && submitted !== stored ? 'MANUAL' : 'AUTO');
        });
      }
    } else {
      // New variant added to an existing product.
      const signature = signatureOf(Object.entries(inputVariant.attributeValueIds ?? {}).map(([attributeId, attributeValueId]) => ({ attributeId, attributeValueId })));
      const clash = existingBySignature.get(signature);
      if (clash) {
        // A hidden (or otherwise existing) combination keeps its identity.
        throw new ValidationError(
          clash.hiddenAt
            ? 'This combination is hidden — restore it from the hidden variants section instead of recreating it.'
            : 'Duplicate variant combination detected.',
          { variants: [clash.hiddenAt ? 'This combination is hidden — restore it instead of recreating it.' : 'Duplicate variant combination detected'] },
        );
      }
      const barcode = await resolveSellableBarcode(tx, inputVariant.barcode);
      const created = await tx.productVariant.create({
        data: {
          productId,
          sku: inputVariant.sku,
          barcode,
          label,
          sellingPrice: pricing.sellingPrice,
          discountPrice: pricing.discountPrice,
          discountDisabled: pricing.discountDisabled,
          lowStockThreshold: pricing.lowStockThreshold,
          imageUrl: pricing.imageUrl,
          isActive: pricing.isActive,
          position: index,
        },
        select: { id: true },
      });
      for (const row of resolvedRows) {
        await tx.productVariantAttribute.create({
          data: { variantId: created.id, attributeId: row.attributeId, attributeValueId: row.attributeValueId },
        });
      }
      touched.push(created.id);
      const createdItem = await tx.stockItem.create({
        data: {
          sku: inputVariant.sku,
          barcode,
          productId,
          variantId: created.id,
          title: product.title,
          variantLabel: label === DEFAULT_VARIANT_LABEL ? null : label,
          listPrice: product.sellingPrice,
          sellingPrice: product.sellingPrice,
          discountPrice: null,
          lowStockThreshold: pricing.lowStockThreshold,
          currentCost: mayEditCosts ? decOrNull(inputVariant.cost) : null,
        },
        select: { id: true },
      });
      await claimSellableBarcode(tx, barcode, createdItem.id, inputVariant.barcode ? 'MANUAL' : 'AUTO');
    }
  }

  /*
   * Variants that are no longer in the payload.
   *
   * Removal has four outcomes, in priority order:
   *  1. already hidden  → left exactly as they are;
   *  2. barcode-bearing (variant OR its stock item) → HIDDEN, never deleted:
   *     printed labels and physical stickers still reference the code, so the
   *     variant keeps its id, barcode, stock item and history and only stops
   *     being selectable/sellable. It can be restored from the editor without
   *     losing its identity, and its combination is never regenerated;
   *  3. history/stock protection (unchanged) → deactivated;
   *  4. never traded, zero stock, no barcode (unchanged) → deleted.
   */
  for (const variant of existing) {
    if (keep.has(variant.id)) continue;
    if (variant.hiddenAt) continue; // hidden stays hidden; nothing to do
    const stock = variant.stockItem;
    const hasHistory =
      (stock?._count.movements ?? 0) > 0 ||
      (stock?._count.orderLines ?? 0) > 0 ||
      (stock?._count.purchaseLines ?? 0) > 0 ||
      (stock?._count.transferLines ?? 0) > 0;
    const hasStock = (stock?.balances ?? []).some((balance) => balance.quantity !== 0);
    const hasBarcode = Boolean(variant.barcode || stock?.barcode);
    if (hasBarcode) {
      await tx.productVariant.update({ where: { id: variant.id }, data: { hiddenAt: new Date(), isActive: false } });
      if (stock) await tx.stockItem.update({ where: { id: stock.id }, data: { isActive: false } });
    } else if (hasHistory || hasStock) {
      await tx.productVariant.update({ where: { id: variant.id }, data: { isActive: false } });
      if (stock) await tx.stockItem.update({ where: { id: stock.id }, data: { isActive: false } });
    } else {
      // Never traded: drop the stock item first (StockItem references the variant),
      // then the variant itself. Movement rows are immutable and never deleted.
      await tx.productVariantAttribute.deleteMany({ where: { variantId: variant.id } });
      if (stock) {
        await tx.inventoryBalance.deleteMany({ where: { stockItemId: stock.id } });
        await tx.stockItem.delete({ where: { id: stock.id } });
      }
      await tx.productVariant.delete({ where: { id: variant.id } });
    }
  }

  await syncStockItemProjections(tx, productId, { variantIds: touched });
}

/**
 * Brings a product's attribute axes in line with the form: adds newly selected
 * attributes (with their currently active values), removes deselected ones,
 * stores the product-specific image priority, and saves every attribute photo.
 *
 * Removing an axis cascades to its value rows and any photo hanging off them,
 * which is correct — an attribute the product no longer varies by cannot affect
 * a variant image. Existing value rows are kept even when a value is deactivated
 * in the catalogue: a variant may still point at it, and identity is history.
 */
export async function syncProductAttributes(
  tx: Tx,
  productId: string,
  attributeIds: string[],
  attributeImages: NonNullable<UpdateProductInput['attributeImages']> = [],
  priorities: NonNullable<UpdateProductInput['attributePriorities']> = [],
  selections: NonNullable<UpdateProductInput['attributeSelections']> = [],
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
    if (definitions.length !== toAdd.length) throw new ValidationError('One or more attributes are invalid.');
    for (const [index, definition] of definitions.entries()) {
      const row = await tx.productAttribute.create({
        data: { productId, attributeId: definition.id, imagePriority: attributeIds.indexOf(definition.id) + index },
        select: { id: true },
      });
      if (definition.values.length > 0) {
        await tx.productAttributeValue.createMany({
          data: definition.values.map((value) => ({ productAttributeId: row.id, attributeValueId: value.id })),
        });
      }
    }
  }

  // Newly available values of an axis the product already use become rows on
  // this product too — the catalogue is the source, stale copies are the bug.
  // They arrive UNSELECTED: the generation subset is explicit, and the value
  // shows up in the attribute's dropdown where the user can select it.
  const currentRows = await tx.productAttribute.findMany({
    where: { productId },
    select: { id: true, attributeId: true, values: { select: { attributeValueId: true } } },
  });
  for (const row of currentRows) {
    const present = new Set(row.values.map((value) => value.attributeValueId));
    const active = await tx.attributeValue.findMany({
      where: { attributeId: row.attributeId, isActive: true },
      select: { id: true },
    });
    const missing = active.filter((value) => !present.has(value.id));
    if (missing.length > 0) {
      await tx.productAttributeValue.createMany({
        data: missing.map((value) => ({ productAttributeId: row.id, attributeValueId: value.id })),
      });
    }
  }

  /*
   * Persisted selection subset (form: searchable multi-selects per attribute).
   * Absent selections leave every flag untouched, so older API callers keep
   * working unchanged. Submitted values must belong to the attribute; rows for
   * values the product keeps (photos, variant references) survive unselected.
   */
  if (selections.length > 0) {
    const rows = await tx.productAttribute.findMany({
      where: { productId },
      select: { id: true, attributeId: true, values: { select: { id: true, attributeValueId: true, selected: true } } },
    });
    const selectionByAttribute = new Map(selections.map((entry) => [entry.attributeId, new Set(entry.valueIds)] as const));
    for (const row of rows) {
      const chosen = selectionByAttribute.get(row.attributeId);
      if (!chosen) continue;
      const known = new Set(row.values.map((value) => value.attributeValueId));
      for (const valueId of chosen) {
        if (!known.has(valueId)) {
          throw new ValidationError('One or more attribute selections are invalid.', {
            attributeSelections: ['One or more attribute selections are invalid.'],
          });
        }
      }
      for (const value of row.values) {
        if (value.selected !== chosen.has(value.attributeValueId)) {
          await tx.productAttributeValue.update({ where: { id: value.id }, data: { selected: chosen.has(value.attributeValueId) } });
        }
      }
    }
  }

  const priorityByAttribute = new Map(priorities.map((entry) => [entry.attributeId, entry.imagePriority]));
  if (priorityByAttribute.size > 0) {
    const rows = await tx.productAttribute.findMany({ where: { productId }, select: { id: true, attributeId: true } });
    for (const row of rows) {
      const priority = priorityByAttribute.get(row.attributeId);
      if (priority !== undefined) {
        await tx.productAttribute.update({ where: { id: row.id }, data: { imagePriority: priority } });
      }
    }
  }

  await applyAttributeImages(tx, productId, attributeImages);
}

export async function resolveVariantValueRows(tx: Tx, attributeValueIds: Record<string, string>, attributeRows: Map<string, string>) {
  const rows: Array<{ attributeId: string; attributeValueId: string }> = [];
  const attributeOrder = new Map([...attributeRows.keys()].map((attributeId, index) => [attributeId, index]));
  const entries = Object.entries(attributeValueIds).sort(
    ([left], [right]) => (attributeOrder.get(left) ?? Number.MAX_SAFE_INTEGER) - (attributeOrder.get(right) ?? Number.MAX_SAFE_INTEGER),
  );
  for (const [attributeId, valueId] of entries) {
    if (attributeRows.size > 0 && !attributeRows.has(attributeId)) continue;
    // A deactivated value still identifies an existing variant; it just cannot be
    // chosen for a new one. Accepting it here keeps saved variants saveable.
    const value = await tx.attributeValue.findFirst({ where: { id: valueId, attributeId }, select: { id: true, isActive: true } });
    if (!value) throw new ValidationError('Variant attribute value is invalid.');
    rows.push({ attributeId, attributeValueId: value.id });
  }
  return rows;
}

export async function labelsForValues(tx: Tx, rows: Array<{ attributeValueId: string }>): Promise<string[]> {
  const values = await tx.attributeValue.findMany({
    where: { id: { in: rows.map((row) => row.attributeValueId) } },
    select: { id: true, value: true },
  });
  return rows.map((row) => values.find((value) => value.id === row.attributeValueId)?.value ?? '');
}

/**
 * Regular products are a product with one implicit stock item and no variant row.
 *
 * `barcode` carries the form's manual barcode for this item:
 *  - absent/empty → the stored barcode is kept (an assigned barcode never
 *    disappears because a field was cleared); a stock item without one is
 *    backfilled with a fresh allocation;
 *  - equal to the stored value → no-op;
 *  - different → an explicit replacement, validated (format + uniqueness
 *    excluding this stock item) and written together with its registry claim
 *    in this transaction.
 */
export async function ensureRegularStockItem(
  tx: Tx,
  productId: string,
  data: { sku: string; title: string; currentCost: Prisma.Decimal | null; mayEditCosts: boolean; barcode?: string | null },
): Promise<string> {
  const existing = await tx.stockItem.findFirst({
    where: { productId, variantId: null },
    orderBy: { createdAt: 'asc' },
    select: { id: true, barcode: true },
  });
  if (existing) {
    const submitted = data.barcode?.trim() ?? '';
    let barcode: string;
    if (submitted && submitted !== existing.barcode) {
      try {
        assertValidEan13(submitted);
      } catch (error) {
        throw new ValidationError(error instanceof Error ? error.message : 'The replacement barcode is not a valid EAN-13.', {
          barcode: ['A barcode must be 13 digits with a valid check digit.'],
        });
      }
      if (!(await isBarcodeAvailable(tx, submitted, existing.id))) {
        throw new ValidationError(`The barcode ${submitted} is already used by another item.`, {
          barcode: ['That barcode is already used by another item.'],
        });
      }
      barcode = submitted;
    } else if (existing.barcode) {
      barcode = existing.barcode;
    } else {
      barcode = await nextSellableBarcode(tx);
    }
    await tx.stockItem.update({
      where: { id: existing.id },
      data: {
        sku: data.sku,
        title: data.title,
        ...(barcode !== existing.barcode ? { barcode } : {}),
        ...(data.mayEditCosts ? { currentCost: data.currentCost } : {}),
      },
    });
    await claimSellableBarcode(tx, barcode, existing.id, submitted && submitted !== existing.barcode ? 'MANUAL' : 'AUTO');
    return existing.id;
  }
  const product = await tx.product.findUniqueOrThrow({
    where: { id: productId },
    select: { sellingPrice: true, discountPrice: true, primaryImage: true },
  });
  const barcode = await resolveSellableBarcode(tx, data.barcode);
  const created = await tx.stockItem.create({
    data: {
      sku: data.sku,
      barcode,
      productId,
      title: data.title,
      variantLabel: null,
      listPrice: product.sellingPrice,
      sellingPrice: product.sellingPrice,
      discountPrice: product.discountPrice,
      imageUrl: product.primaryImage,
      currentCost: data.mayEditCosts ? data.currentCost : null,
    },
    select: { id: true },
  });
  await claimSellableBarcode(tx, barcode, created.id, data.barcode ? 'MANUAL' : 'AUTO');
  return created.id;
}

/** Guards the "product type is immutable" rule with one message. */
export function assertProductType(current: string, requested: string): void {
  if (current !== requested) {
    throw new DomainError('Product type cannot be changed after creation.', 'TYPE_IMMUTABLE');
  }
}
