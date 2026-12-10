/**
 * Cost propagation for the purchase line builder.
 *
 * Kept as plain functions so the rule is testable without React: a base cost
 * fills every variant whose cost has not been typed, and typing a variant cost
 * takes that variant out of the base cost's reach for good (until the field is
 * cleared again).
 */
export type CostedVariant = { unitCost: string; costLocked?: boolean };

/**
 * The old implementation only wrote into variants whose cost was still empty.
 * Because a controlled input re-runs on every keystroke, the first character
 * filled the field and every later character was dropped, leaving a variant
 * cost of "5" while the base field showed "5000" — the one-digit bug.
 *
 * The base value is the truth for unlocked variants, whatever their current
 * string is, so typing "5", "50", "500" lands as "5", "50", "500".
 */
export function applyBaseCost<V extends CostedVariant>(variants: V[], value: string): V[] {
  return variants.map((variant) => (variant.costLocked ? variant : { ...variant, unitCost: value }));
}

/**
 * A typed variant cost locks that variant. Clearing it unlocks, so the base cost
 * takes over again rather than stranding the variant on an empty field.
 */
export function applyVariantCost<V extends CostedVariant>(variant: V, value: string): V {
  return { ...variant, unitCost: value, costLocked: value !== '' };
}
