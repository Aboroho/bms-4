/**
 * Order-line image resolution for the order-detail read model.
 *
 * `OrderLine.imageUrl` is a historical snapshot: an order created before the
 * product had a photo keeps a blank snapshot forever, so the detail page would
 * show an empty placeholder even though the product has an image today. The
 * current effective sellable-item image (variant + attribute inheritance
 * already applied) lives on the `StockItem.imageUrl` projection.
 *
 * Resolution priority — historical first, live projection second, placeholder
 * last:
 *
 *   1. `OrderLine.imageUrl` whenever it holds a usable value (never replaced);
 *   2. the current `StockItem.imageUrl` of the line's stock item;
 *   3. nothing — the UI renders its placeholder for a null image.
 *
 * The helpers here are pure; the loader batches the stock-item read (one
 * `findMany` over the deduped ids, skipped entirely when no line needs a
 * fallback) and applies the result to its response copy. The cached aggregate
 * is never expanded and never mutated — the fallback lives outside Redis, so
 * product image changes need no order-cache invalidation.
 */

/** The slice of an order line the image resolution needs. */
export type OrderLineImageRef = {
  id: string;
  stockItemId: string;
  imageUrl?: string | null;
};

/** A usable image value: non-empty after trimming. */
function usableImage(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * The stock items whose current image is needed to fill in missing historical
 * snapshots. Deduplicated so the loader issues ONE batched read regardless of
 how many lines of the same product the order carries.
 */
export function stockItemIdsNeedingImageFallback(lines: readonly OrderLineImageRef[]): string[] {
  const ids = new Set<string>();
  for (const line of lines) {
    if (!usableImage(line.imageUrl)) ids.add(line.stockItemId);
  }
  return [...ids];
}

/**
 * Builds the resolved response lines: every line keeps its own historical
 * image when it has one; a missing snapshot is replaced by the stock item's
 * current image when that exists, and stays null (→ UI placeholder) when
 * neither source provides one. The input array is never mutated — the loader
 * spreads this over the response copy, leaving the cached aggregate untouched.
 */
export function applyOrderLineImageFallback<T extends OrderLineImageRef>(
  lines: readonly T[],
  imageByStockItemId: ReadonlyMap<string, string>,
): T[] {
  return lines.map((line) => {
    if (usableImage(line.imageUrl)) return line;
    const live = imageByStockItemId.get(line.stockItemId);
    return live ? { ...line, imageUrl: live } : line;
  });
}
