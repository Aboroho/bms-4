/**
 * Low-stock threshold policy.
 *
 * The product carries the default threshold; a sellable item (one per variant,
 * or the single item of a regular product) may override it. That gives three
 * states and only three:
 *
 * | product threshold | item threshold | effective threshold |
 * | ----------------- | -------------- | ------------------- |
 * | 10                | null           | 10 (inherited)      |
 * | 10                | 3              | 3 (override)        |
 * | null              | 5              | 5                   |
 * | null              | null           | null (no low-stock warning) |
 *
 * Changing the product default therefore never overwrites an explicit override,
 * and clearing an override restores the inherited value. Inventory list, stock
 * status and reporting all read the effective value from here rather than
 * picking one column.
 */
export function effectiveLowStockThreshold(
  productThreshold: number | null | undefined,
  itemThreshold: number | null | undefined,
): number | null {
  if (itemThreshold !== null && itemThreshold !== undefined) return itemThreshold;
  if (productThreshold !== null && productThreshold !== undefined) return productThreshold;
  return null;
}

/** True when the available quantity is at or below the effective threshold. */
export function isLowStock(available: number, threshold: number | null | undefined): boolean {
  if (threshold === null || threshold === undefined) return false;
  return available <= threshold;
}

/** True when the item no longer inherits its threshold from the product. */
export function hasThresholdOverride(itemThreshold: number | null | undefined): boolean {
  return itemThreshold !== null && itemThreshold !== undefined;
}
