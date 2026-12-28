/**
 * Pure cart-import logic for the order form.
 *
 * Kept out of the hooks so the merge rules are unit-testable: importing cart
 * items uses the existing picker/line state shapes, merges duplicate variants
 * into the lines already on the form, and never overwrites an existing line's
 * edited price or discount. Everything monetary comes from the hydrated
 * (server) record — never from the cart's display snapshot.
 */

import type { OrderDraftLine } from '@/features/orders/ui/components//order-line-table';
import type { PickedOrderLine } from '@/features/orders/ui/components//order-product-picker';
import type { HydratedCartPickerItem } from '@/features/orders/application/queries/picker';
import type { PickerStockScope } from '@/features/orders/application/queries/picker';

/** One cart item as it arrives at import time: hydrated record + requested quantity. */
export type CartImportRequest = {
  stockItemId: string;
  quantity: number;
};

/** A cart item that could not become a line, and why — surfaced so staff can remove it. */
export type CartImportIssue = {
  stockItemId: string;
  sku: string;
  productTitle: string;
  quantity: number;
  reason: 'INVALID' | 'INACTIVE' | 'OUT_OF_STOCK_IN_STORE' | 'UNCHECKED';
  message: string;
};

export type CartImportResult = {
  lines: OrderDraftLine[];
  picked: PickedOrderLine[];
  /** Units added to the form (new lines + merged quantities). */
  addedUnits: number;
  addedLines: number;
  issues: CartImportIssue[];
};

/**
 * Merges hydrated cart items into the current draft lines and picker
 * selection.
 *
 * - An existing line for the same stock item has its quantity INCREASED by
 *   the cart quantity; its edited unit price, discount and list price are
 *   preserved untouched.
 * - A new line is built exactly the way the picker builds one, priced from
 *   the hydrated record.
 * - Invalid or inactive items are not added; they come back as issues. For an
 *   in-store sale, an item with no available stock at the selected store is
 *   also refused (mirroring the picker's in-store rule) and comes back as an
 *   issue — the server still re-validates on submit.
 */
export function mergeCartIntoLines(params: {
  lines: OrderDraftLine[];
  picked: PickedOrderLine[];
  hydrated: HydratedCartPickerItem[];
  requests: CartImportRequest[];
  availability: Record<string, PickerStockScope>;
  inStore: boolean;
  /** Display fallbacks for items the server could not identify. */
  snapshots?: Record<string, { sku: string; productTitle: string }>;
}): CartImportResult {
  const { hydrated, requests, availability, inStore } = params;
  const hydratedById = new Map(hydrated.map((item) => [item.stockItemId, item]));
  const lines = [...params.lines];
  const picked = [...params.picked];
  const issues: CartImportIssue[] = [];
  let addedUnits = 0;
  let addedLines = 0;

  for (const request of requests) {
    const quantity = Math.max(1, Math.floor(request.quantity));
    const record = hydratedById.get(request.stockItemId);
    const snapshot = params.snapshots?.[request.stockItemId];
    const fallbackName = { sku: snapshot?.sku ?? request.stockItemId, productTitle: snapshot?.productTitle ?? 'Unknown product' };

    if (!record || record.status === 'INVALID') {
      issues.push({
        stockItemId: request.stockItemId,
        ...fallbackName,
        quantity,
        reason: 'INVALID',
        message: 'This product no longer exists and was not added.',
      });
      continue;
    }
    if (record.status === 'INACTIVE' || !record.variantId || record.unitPrice === null || record.listPrice === null || record.sku === null || record.productTitle === null) {
      issues.push({
        stockItemId: request.stockItemId,
        sku: record.sku ?? fallbackName.sku,
        productTitle: record.productTitle ?? fallbackName.productTitle,
        quantity,
        reason: 'INACTIVE',
        message: 'This product or variant is no longer active and was not added.',
      });
      continue;
    }
    /*
     * Unknown availability is not zero: if the scope check produced no figure
     * for this item, the line is not added at all (and says why) instead of
     * being imported as if the shelf were empty — or, worse, as if it were
     * full. The caller can simply import again once the check answers.
     */
    const scopeAtStore = availability[request.stockItemId];
    if (!scopeAtStore) {
      issues.push({
        stockItemId: request.stockItemId,
        sku: record.sku,
        productTitle: record.productTitle,
        quantity,
        reason: 'UNCHECKED',
        message: 'Stock at this store could not be checked, so this item was not added. Import again when the check completes.',
      });
      continue;
    }
    const availableAtStore = scopeAtStore.store;
    if (inStore && availableAtStore <= 0) {
      issues.push({
        stockItemId: request.stockItemId,
        sku: record.sku,
        productTitle: record.productTitle,
        quantity,
        reason: 'OUT_OF_STOCK_IN_STORE',
        message: 'No stock available at this store, so it cannot be sold in-store.',
      });
      continue;
    }

    const existingIndex = lines.findIndex((line) => line.stockItemId === request.stockItemId);
    if (existingIndex >= 0) {
      const existing = lines[existingIndex]!;
      const nextQuantity = (Number(existing.quantity) || 0) + quantity;
      // Same in-store rule as the scanner: a counter sale cannot be increased
      // beyond the stock physically available at the store.
      if (inStore && nextQuantity > availableAtStore) {
        issues.push({
          stockItemId: request.stockItemId,
          sku: record.sku,
          productTitle: record.productTitle,
          quantity,
          reason: 'OUT_OF_STOCK_IN_STORE',
          message: `Only ${availableAtStore} available at this store — quantity was not increased.`,
        });
        continue;
      }
      lines[existingIndex] = { ...existing, quantity: String(nextQuantity) };
      const pickedIndex = picked.findIndex((pick) => pick.stockItemId === request.stockItemId);
      if (pickedIndex >= 0) picked[pickedIndex] = { ...picked[pickedIndex]!, quantity: nextQuantity };
      addedUnits += quantity;
      continue;
    }

    const newLine: OrderDraftLine = {
      key: record.variantId,
      stockItemId: record.stockItemId,
      sku: record.sku,
      title: record.productTitle,
      variantLabel: record.variantLabel,
      imageUrl: record.imageUrl,
      chips: record.chips,
      productId: record.productId,
      attributeSelection: record.attributeSelection,
      available: availableAtStore,
      listPrice: record.listPrice,
      quantity: String(quantity),
      unitPrice: record.unitPrice,
      // Cart records carry no negotiated discount: the line starts clean.
      discountType: null,
      discountValue: '',
    };
    lines.push(newLine);
    picked.push({
      variantId: record.variantId,
      stockItemId: record.stockItemId,
      sku: record.sku,
      productTitle: record.productTitle,
      variantLabel: record.variantLabel,
      imageUrl: record.imageUrl,
      chips: record.chips,
      productId: record.productId,
      attributeSelection: record.attributeSelection,
      unitPrice: record.unitPrice,
      listPrice: record.listPrice,
      quantity,
    });
    addedLines += 1;
    addedUnits += quantity;
  }

  return { lines, picked, addedUnits, addedLines, issues };
}
