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

/**
 * Compact action controls for the Stock and Inventory mobile sections.
 *
 * The shared `Button` carries a 44px minimum tap target on small screens, which
 * is right for primary actions but made a row of secondary list actions — Quick
 * view, Stores, Add — eat most of a phone card. These classes are applied at the
 * Stock/Inventory call sites only, so the global button defaults stay untouched
 * and no unrelated module changes. 32px is still a comfortable target, and the
 * icons and horizontal padding are trimmed to match.
 */
export const COMPACT_ACTION_CLASS =
  'h-8 min-h-8 shrink-0 gap-1 px-2 text-xs has-[>svg]:px-2 [&_svg:not([class*="size-"])]:size-3.5';

/** The same 32px height for icon-only square controls (steppers, expanders). */
export const COMPACT_ICON_ACTION_CLASS = 'size-8 min-h-8 min-w-8 shrink-0';
