'use client';

import * as React from 'react';
import type { OrderDraftLine, VariantChangeOutcome } from '@/features/orders/ui/components//order-line-table';
import type { PickedOrderLine } from '@/features/orders/ui/components//order-product-picker';
import type { ScannedVariantResult } from '@/features/pos/server';
import { orderPickerStockScopesAction, orderProductDetailAction } from '@/features/orders/server/picker.actions';
import type { HydratedCartPickerItem, PickerProduct, PickerStockScope } from '@/features/orders/application/queries/picker';
import { resolveSelectionAfterChange } from '@/features/catalogue/domain/variant-selection';
import { sellableSelectionInputFor } from '@/features/orders/ui/components/order-picker-shared';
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
      productId: line.productId ?? null,
      attributeSelection: line.attributeSelection ?? null,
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
          productId: pick.productId ?? existing?.productId ?? null,
          attributeSelection: pick.attributeSelection ?? existing?.attributeSelection ?? null,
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
          productId: line.productId ?? existing?.productId ?? null,
          attributeSelection: line.attributeSelection ?? existing?.attributeSelection ?? null,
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
          productId: existingLine.productId ?? item.productId,
          attributeSelection: existingLine.attributeSelection ?? null,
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
      productId: item.productId,
      attributeSelection: null,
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
      productId: item.productId,
      attributeSelection: null,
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

  /*
   * Product detail (axes + variants) for lines whose attributes can be edited
   * in place. Loaded once per product per form session via the picker's own
   * detail action — never a fresh catalogue search — and cached in
   * `detailByProduct`, so switching attributes back and forth costs no
   * requests. Lines added by scan or cart import carry only the product id;
   * their selection is derived from this detail. A failed load keeps its
   * requested marker for the session: the line simply keeps its chips and
   * stays submittable as-is, and a remount retries.
   */
  const [detailByProduct, setDetailByProduct] = React.useState<Record<string, PickerProduct>>({});
  const detailRequestedRef = React.useRef<Set<string>>(new Set());
  const detailIdsKey = React.useMemo(
    () => [...new Set(lines.map((line) => line.productId).filter((id): id is string => Boolean(id)))].sort().join(','),
    [lines],
  );
  React.useEffect(() => {
    if (!detailIdsKey) return;
    for (const productId of detailIdsKey.split(',')) {
      if (detailRequestedRef.current.has(productId)) continue;
      detailRequestedRef.current.add(productId);
      void orderProductDetailAction(productId)
        .then((result) => {
          if (result.ok && result.data) {
            setDetailByProduct((current) => ({ ...current, [productId]: result.data! }));
          }
        })
        .catch(() => {
          // Same as a failed load: chips remain, editing is simply unavailable.
        });
    }
  }, [detailIdsKey]);

  /**
   * The selectable-axis selection a line currently represents: its stored
   * selection when it has one, completed from the loaded product detail (the
   * variant the line keys to names one value per axis). Lines from before
   * structured selections existed derive theirs here; a retired variant that
   * no longer appears in the detail yields whatever was stored.
   */
  const selectionForLine = React.useCallback(
    (line: OrderDraftLine): Record<string, string> => {
      const stored = line.attributeSelection ?? {};
      const product = line.productId ? detailByProduct[line.productId] : undefined;
      if (!product) return stored;
      const variant = product.variants.find((candidate) => candidate.id === line.key);
      if (!variant) return stored;
      const selection: Record<string, string> = { ...stored };
      for (const axis of product.axes) {
        if (selection[axis.attributeId]) continue;
        const hit = axis.values.find((value) => variant.attributeValueIds.includes(value.id));
        if (hit) selection[axis.attributeId] = hit.id;
      }
      return selection;
    },
    [detailByProduct],
  );

  /**
   * Edits one selectable attribute of an existing line in place: resolves the
   * repaired combination through the catalogue's shared variant-selection
   * rules and rewrites the line onto the new variant — new variant/stock-item
   * identity, SKU, label, image, prices and chips, quantity and line discount
   * preserved. Availability resets to unknown: the recheck effect keyed on
   * the line set refetches fresh figures for the new stock item (its
   * cancellation guard means a slow earlier response can never land), and
   * the server revalidates at save exactly as before. When the resolved
   * variant already has a line, quantities merge into it (its pricing and
   * discount survive, mirroring cart import) and the edited line goes away —
   * duplicate variant lines can never exist.
   */
  const changeLineVariant = (key: string, attributeId: string, valueId: string): VariantChangeOutcome => {
    const line = lines.find((candidate) => candidate.key === key);
    if (!line) return { status: 'unavailable' };
    const product = line.productId ? detailByProduct[line.productId] : undefined;
    if (!product || product.axes.length === 0) return { status: 'unavailable' };
    const resolved = resolveSelectionAfterChange(sellableSelectionInputFor(product), selectionForLine(line), attributeId, valueId);
    if (!resolved) return { status: 'invalid' };
    const variant = product.variants.find((candidate) => candidate.id === resolved.variant.id);
    if (!variant?.stockItemId) return { status: 'invalid' };
    if (variant.id === line.key) return { status: 'unchanged' };

    const quantity = Number(line.quantity) || 1;
    const duplicate = lines.find((candidate) => candidate.key === variant.id);
    if (duplicate) {
      const mergedQuantity = (Number(duplicate.quantity) || 0) + quantity;
      applyLines(
        lines
          .filter((candidate) => candidate.key !== key)
          .map((candidate) => (candidate.key === variant.id ? { ...candidate, quantity: String(mergedQuantity) } : candidate)),
      );
      return { status: 'merged', sku: variant.sku };
    }

    const chips = product.axes
      .map((axis) => axis.values.find((value) => value.id === resolved.selection[axis.attributeId])?.value)
      .filter((value): value is string => Boolean(value));
    applyLines(
      lines.map((candidate) =>
        candidate.key === key
          ? {
              ...candidate,
              key: variant.id,
              stockItemId: variant.stockItemId!,
              sku: variant.sku,
              variantLabel: variant.label === 'Default' ? null : variant.label,
              imageUrl: variant.imageUrl ?? product.imageUrl,
              chips,
              productId: product.id,
              attributeSelection: resolved.selection,
              available: undefined,
              listPrice: variant.sellingPrice,
              unitPrice: variant.unitPrice,
            }
          : candidate,
      ),
    );
    return { status: 'changed', sku: variant.sku };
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
    detailByProduct,
    selectionForLine,
    changeLineVariant,
    shortLines,
    shortVisibleLines,
    visibleLoaded,
    combinedShort,
    transferResolvable,
    stockCheckKey,
    resetLines,
  };
}
