'use client';

import * as React from 'react';
import type { OrderDraftLine } from '@/features/orders/ui/components//order-line-table';
import type { PickedOrderLine } from '@/features/orders/ui/components//order-product-picker';
import type { ScannedVariantResult } from '@/features/pos/server';
import { orderPickerStockScopesAction } from '@/features/orders/server/picker.actions';
import type { HydratedCartPickerItem, PickerStockScope } from '@/features/orders/application/queries/picker';
import { mergeCartIntoLines, type CartImportIssue, type CartImportRequest, type CartImportResult } from '@/features/orders/ui/forms/cart-import';

type LineHookDeps = {
  initialLines: OrderDraftLine[];
  inStore: boolean;
  storeId: string;
  setErrors: React.Dispatch<React.SetStateAction<Record<string, string>>>;
};

/**
 * Line selection and stock availability for the order form: the draft basket,
 * the picker's selected items, the live per-store availability both views read
 * from, and the sync that keeps them honest with each other and with the server.
 */
export function useOrderLineSelection({ initialLines, inStore, storeId, setErrors }: LineHookDeps) {
  const [lines, setLines] = React.useState<OrderDraftLine[]>(initialLines);
  // The picker owns variant identity; the table owns the money. Keeping both in
  // sync means reopening the picker always shows the real quantities.
  const [picked, setPicked] = React.useState<PickedOrderLine[]>(
    initialLines.map((line) => ({
      variantId: line.key,
      stockItemId: line.stockItemId,
      sku: line.sku,
      productTitle: line.title,
      variantLabel: line.variantLabel,
      imageUrl: line.imageUrl,
      chips: line.chips,
      unitPrice: line.unitPrice,
      listPrice: line.listPrice,
      quantity: Number(line.quantity) || 1,
    })),
  );
  /*
   * Real per-store availability, reported by the picker as it fetches. It used to
   * be a state variable that was never written to, so `available[x] ?? 0` said
   * every line had no stock: every line rendered "Pre-order, short by N" and the
   * order looked like a pre-order no matter what was on the shelf.
   */
  const [available, setAvailable] = React.useState<Record<string, number>>({});
  /**
   * The second figure the picker reports: AVAILABLE across the deduplicated
   * order-creation + stock-visibility union. A line is only "short everywhere"
   * once this figure has actually arrived — an unanswered call is unknown, not
   * zero.
   */
  const [visibleScope, setVisibleScope] = React.useState<Record<string, number>>({});
  const applyAvailability = React.useCallback((reported: Record<string, number>) => {
    setAvailable((current) => ({ ...current, ...reported }));
  }, []);
  const applyScopes = React.useCallback((reported: Record<string, PickerStockScope>) => {
    const storeFigures: Record<string, number> = {};
    const visibleFigures: Record<string, number> = {};
    for (const [id, figure] of Object.entries(reported)) {
      storeFigures[id] = figure.store;
      visibleFigures[id] = figure.visible;
    }
    setAvailable((current) => ({ ...current, ...storeFigures }));
    setVisibleScope((current) => ({ ...current, ...visibleFigures }));
  }, []);
  /*
   * Lines carry the availability they were added with, which is a snapshot. Once
   * the picker reports the real figure, or the chosen store changes, every line
   * tracking that stock item is brought up to date — otherwise a line added
   * before the number loaded would keep claiming to be short.
   */
  React.useEffect(() => {
    setLines((current) => {
      let changed = false;
      const next = current.map((line) => {
        const figure = available[line.stockItemId];
        if (figure === undefined || figure === line.available) return line;
        changed = true;
        return { ...line, available: figure };
      });
      return changed ? next : current;
    });
  }, [available]);

  // Picker -> table. Quantities typed in the table are preserved by key so the
  // two views never fight over the same line.
  const applyPicked = (next: PickedOrderLine[]) => {
    setPicked(next);
    setLines((current) =>
      next.map((pick) => {
        const existing = current.find((line) => line.key === pick.variantId);
        return {
          key: pick.variantId,
          stockItemId: pick.stockItemId,
          sku: pick.sku,
          title: pick.productTitle,
          variantLabel: pick.variantLabel,
          imageUrl: pick.imageUrl,
          chips: pick.chips,
          available: existing?.available ?? available[pick.stockItemId],
          listPrice: pick.listPrice,
          quantity: String(pick.quantity),
          unitPrice: existing?.unitPrice ?? pick.unitPrice,
          discountType: existing?.discountType ?? 'FIXED',
          discountValue: existing?.discountValue ?? '',
        };
      }),
    );
    setErrors((previous) => ({ ...previous, lines: '' }));
  };

  // Table -> picker. Removing or re-quantifying a row must be reflected in the
  // selected-items panel when the picker is reopened.
  const applyLines = (next: OrderDraftLine[]) => {
    setLines(next);
    setErrors((previous) => ({ ...previous, lines: '' }));
    setPicked((current) =>
      next.map((line) => {
        const existing = current.find((pick) => pick.variantId === line.key);
        return {
          variantId: line.key,
          stockItemId: line.stockItemId,
          sku: line.sku,
          productTitle: line.title,
          variantLabel: line.variantLabel,
          imageUrl: line.imageUrl,
          chips: line.chips,
          unitPrice: existing?.unitPrice ?? line.unitPrice,
          listPrice: line.listPrice,
          quantity: Number(line.quantity) || 1,
        };
      }),
    );
  };

  const handleScanAdd = (item: ScannedVariantResult) => {
    // Always record the live availability from the scan lookup.
    setAvailable((current) => ({ ...current, [item.stockItemId]: item.available }));
    const availableUnits = item.available;
    const existingLine = lines.find((line) => line.key === item.variantId);

    if (inStore && availableUnits <= 0) {
      return { ok: false as const, message: `${item.sku} is out of stock at this store and cannot be sold in-store.` };
    }
    const nextQty = (existingLine ? Number(existingLine.quantity) || 0 : 0) + 1;
    if (inStore && nextQty > availableUnits) {
      return { ok: false as const, message: `Only ${availableUnits} available for ${item.sku} at this store. Quantity not increased.` };
    }

    if (existingLine) {
      const nextLines = lines.map((line) => line.key === item.variantId ? { ...line, quantity: String(nextQty), available: availableUnits } : line);
      setLines(nextLines);
      setPicked((current) => {
        const exists = current.find((p) => p.variantId === item.variantId);
        if (exists) return current.map((p) => p.variantId === item.variantId ? { ...p, quantity: nextQty } : p);
        // Line existed (e.g. from manual add) but picked wasn't in sync - keep in sync.
        return [...current, {
          variantId: item.variantId,
          stockItemId: item.stockItemId,
          sku: item.sku,
          productTitle: item.productTitle,
          variantLabel: item.variantLabel,
          imageUrl: item.imageUrl,
          chips: [],
          unitPrice: existingLine.unitPrice,
          listPrice: existingLine.listPrice,
          quantity: nextQty,
        }];
      });
      setErrors((previous) => ({ ...previous, lines: '' }));
      if (!inStore && nextQty > availableUnits) {
        const shortBy = nextQty - Math.max(availableUnits, 0);
        return { ok: true as const, tone: 'warning' as const, message: `${item.sku} quantity increased to ${nextQty}. Short by ${shortBy} at this store — order will require pre-order handling.` };
      }
      return { ok: true as const, tone: 'success' as const, message: `${item.sku} quantity increased to ${nextQty}.` };
    }

    const newLine: OrderDraftLine = {
      key: item.variantId,
      stockItemId: item.stockItemId,
      sku: item.sku,
      title: item.productTitle,
      variantLabel: item.variantLabel,
      imageUrl: item.imageUrl,
      chips: [],
      available: availableUnits,
      listPrice: item.listPrice,
      quantity: '1',
      unitPrice: item.unitPrice,
      discountType: 'FIXED',
      discountValue: '',
    };
    setLines((current) => [...current, newLine]);
    setPicked((current) => [...current, {
      variantId: item.variantId,
      stockItemId: item.stockItemId,
      sku: item.sku,
      productTitle: item.productTitle,
      variantLabel: item.variantLabel,
      imageUrl: item.imageUrl,
      chips: [],
      unitPrice: item.unitPrice,
      listPrice: item.listPrice,
      quantity: 1,
    }]);
    setErrors((previous) => ({ ...previous, lines: '' }));

    if (!inStore && availableUnits <= 0) {
      return { ok: true as const, tone: 'warning' as const, message: `${item.sku} added. No stock available at this store — this line will be short.` };
    }
    return { ok: true as const, tone: 'success' as const, message: `${item.sku} added to order.` };
  };

  /**
   * Imports hydrated staff-cart items through the SAME line/picker state the
   * picker and scanner use. Duplicate variants merge into existing lines with
   * quantities added; edited prices and discounts on existing lines survive.
   * Store-specific availability rules apply exactly as they do for scanned
   * items — an in-store line can never exceed the store's stock — and the
   * server still re-validates everything when the order is submitted.
   */
  const importCartLines = (params: {
    hydrated: HydratedCartPickerItem[];
    requests: CartImportRequest[];
    availability: Record<string, PickerStockScope>;
    inStore: boolean;
    snapshots?: Record<string, { sku: string; productTitle: string }>;
  }): CartImportResult => {
    applyScopes(params.availability);
    const merged = mergeCartIntoLines({
      lines,
      picked,
      hydrated: params.hydrated,
      requests: params.requests,
      availability: params.availability,
      inStore: params.inStore,
      snapshots: params.snapshots,
    });
    setLines(merged.lines);
    setPicked(merged.picked);
    if (merged.addedUnits > 0) setErrors((previous) => ({ ...previous, lines: '' }));
    return merged;
  };

  // Spec 7.4 F: online orders may exceed stock, but the consequence must be on
  // screen before saving, not discovered afterwards.
  // A line whose availability is still unknown is not "short" — the server
  // revalidates at save; guessing zero here turned every unchecked line into
  // a false pre-order.
  const shortLines = inStore
    ? []
    : lines.filter((line) => line.available !== undefined && Number(line.quantity) > line.available);
  /*
   * Short across every store this user may draw from. Requires the visible
   * figure for every line: without it the server — which recalculates both
   * scopes inside the transaction — is the only authority, so the form does not
   * guess.
   */
  const visibleLoaded = lines.length > 0 && lines.every((line) => visibleScope[line.stockItemId] !== undefined);
  const shortVisibleLines = inStore
    ? []
    : lines.filter((line) => {
        const visible = visibleScope[line.stockItemId];
        return visible !== undefined && Number(line.quantity) > visible;
      });
  const combinedShort = visibleLoaded && shortVisibleLines.length > 0;
  /** Short at the selected store but covered by the combined visible scope. */
  const transferResolvable = visibleLoaded && shortLines.length > 0 && shortVisibleLines.length === 0;
  /*
   * Changing the order store invalidates every availability figure gathered
   * for the previous one: figures are cleared (unknown, not zero) and each
   * line's snapshot is reset, so nothing from the old shelf can be shown —
   * or acted on — for the new store while the recheck below is in flight.
   */
  const previousStoreRef = React.useRef(storeId);
  React.useEffect(() => {
    if (previousStoreRef.current === storeId) return;
    previousStoreRef.current = storeId;
    setAvailable({});
    setVisibleScope({});
    setLines((current) =>
      current.some((line) => line.available !== undefined)
        ? current.map((line) => (line.available === undefined ? line : { ...line, available: undefined }))
        : current,
    );
  }, [storeId]);

  // Recheck against the server whenever the basket, a quantity, or the store
  // changes. Picker availability is only a snapshot; another order may reserve
  // stock while this form is open.
  const stockCheckKey = lines.map((line) => `${line.stockItemId}:${line.quantity}`).sort().join('|');
  React.useEffect(() => {
    if (!storeId || !stockCheckKey) return;
    let current = true;
    const stockItemIds = [...new Set(stockCheckKey.split('|').map((entry) => entry.split(':')[0]!).filter(Boolean))];
    void orderPickerStockScopesAction({ stockItemIds, storeId }).then((result) => {
      if (current && result.ok) applyScopes(result.data);
    });
    return () => {
      current = false;
    };
  }, [storeId, stockCheckKey, applyScopes]);

  /** Empties the basket after a completed sale. */
  const resetLines = () => setLines([]);

  return {
    lines,
    setLines,
    picked,
    setPicked,
    available,
    setAvailable,
    visibleScope,
    applyAvailability,
    applyScopes,
    applyPicked,
    applyLines,
    handleScanAdd,
    importCartLines,
    shortLines,
    shortVisibleLines,
    visibleLoaded,
    combinedShort,
    transferResolvable,
    stockCheckKey,
    resetLines,
  };
}
