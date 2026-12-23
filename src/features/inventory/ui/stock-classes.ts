/**
 * Stock emphasis classes, shared by server pages and client rows.
 *
 * These live in a plain module (not a 'use client' one) because the Inventory
 * summary cards run in a server component and cannot call into a client module.
 * `inventory-indicators.tsx` re-exports them for the client components.
 */

/** Colours available stock the same way the indicator reads: the sellable
 *  figure is the one number users scan for, so a healthy value is green AND
 *  bold everywhere it appears (rows, quick view, breakdowns, summaries).
 *  Zero and negative keep their warning/destructive semantics. */
export function availableClass(available: number) {
  if (available < 0) return "text-destructive font-semibold";
  if (available === 0) return "text-warning-foreground font-medium";
  return "text-success font-bold";
}

/** Same emphasis for `order (visible)` figures: a scope with any sellable
 *  stock reads green; only a fully empty or negative figure changes tone. */
export function scopedAvailableClass(value: { order: number; visible: number }) {
  if (value.order < 0 || value.visible < 0) return "text-destructive font-semibold";
  if (value.order === 0 && value.visible === 0) return "text-warning-foreground font-medium";
  return "text-success font-bold";
}
