/**
 * Variant label content rules.
 *
 * The printing settings decide how the rows LOOK; this module decides what
 * they SAY. Row 1 is always the product's base SKU followed by zero or more
 * attribute values in the user's chosen order, single-space separated. Rows 2
 * and 3 each show exactly one attribute value, selected independently of each
 * other and of row 1 — never derived from it — and each may be left
 * UNCONFIGURED: an omitted row produces no printed line and reserves no
 * vertical space, and the rows below it close up (row 3 follows row 1 with the
 * row-1→row-2 spacing). Only real attribute data from the variant flows in
 * here; a configured row with no value for a variant is a validation problem,
 * never a silently blank line.
 */

export type VariantLabelVariantAttribute = {
  /** Stable `Attribute` id — the same id the configuration refers to. */
  attributeId: string;
  attributeName: string;
  value: string;
};

export type VariantLabelVariant = {
  stockItemId: string;
  productTitle: string;
  baseSku: string;
  /** The variant's own SKU: a lookup aid only — it is never printed. */
  variantSku: string;
  attributeValues: VariantLabelVariantAttribute[];
};

/** Row 1 content: base SKU + the chosen attribute values, single-space separated. */
export function variantLabelRow1(baseSku: string, values: readonly string[]): string {
  return [baseSku, ...values.filter((value) => value.length > 0)].join(' ');
}

/** The variant's actual value for one attribute, or null when it has none. */
export function variantAttributeValue(variant: VariantLabelVariant, attributeId: string): string | null {
  return variant.attributeValues.find((entry) => entry.attributeId === attributeId)?.value ?? null;
}

/** Adds a variant to the print list. Ids are the key, so a variant is never added twice. */
export function addVariantToSelection<T extends VariantLabelVariant>(selected: readonly T[], variant: T): T[] {
  if (selected.some((entry) => entry.stockItemId === variant.stockItemId)) return [...selected];
  return [...selected, variant];
}

/**
 * Validates a whole print batch against the row configuration.
 *
 * A variant that has no value for a CONFIGURED attribute blocks printing and
 * is named in the problem list — nothing is silently omitted or substituted.
 * Unconfigured optional rows (`null`) validate nothing. Configured attributes
 * that are no longer available (deleted or deactivated since the
 * configuration was made) are reported separately and are never printed; the
 * caller is expected to drop them from the configuration.
 */
export function collectVariantLabelProblems(
  variants: readonly VariantLabelVariant[],
  row1AttributeIds: readonly string[],
  row2AttributeId: string | null,
  row3AttributeId: string | null,
  attributeNameById: ReadonlyMap<string, string>,
): string[] {
  const problems: string[] = [];
  const requiredIds = [...row1AttributeIds, ...(row2AttributeId ? [row2AttributeId] : []), ...(row3AttributeId ? [row3AttributeId] : [])];
  for (const variant of variants) {
    for (const attributeId of requiredIds) {
      if (variantAttributeValue(variant, attributeId) === null) {
        const name = attributeNameById.get(attributeId) ?? 'a removed attribute';
        problems.push(`${variant.productTitle} (${variant.variantSku}): no ${name} value.`);
      }
    }
  }
  return problems;
}

/** Attribute ids from the configuration that no longer exist as active definitions. */
export function staleVariantLabelAttributeIds(
  configured: readonly string[],
  availableIds: readonly string[],
): string[] {
  const available = new Set(availableIds);
  return configured.filter((id) => !available.has(id));
}

/** Vertical spacing between the optional rows, in millimetres (printing settings). */
export type VariantLabelSpacing = { row12Mm: number; row23Mm: number };

const NO_SPACING: VariantLabelSpacing = { row12Mm: 0, row23Mm: 0 };

/**
 * Builds the exact rows one variant prints with, assuming prior validation.
 * `row2`/`row3` are `null` when that row is not configured — an omitted row
 * prints nothing and takes no space.
 */
export function buildVariantLabelRows(
  variant: VariantLabelVariant,
  row1AttributeIds: readonly string[],
  row2AttributeId: string | null,
  row3AttributeId: string | null,
): { row1: string; row2: string | null; row3: string | null } {
  const row1 = variantLabelRow1(
    variant.baseSku,
    row1AttributeIds.map((id) => variantAttributeValue(variant, id) ?? ''),
  );
  return {
    row1,
    row2: row2AttributeId ? variantAttributeValue(variant, row2AttributeId) ?? '' : null,
    row3: row3AttributeId ? variantAttributeValue(variant, row3AttributeId) ?? '' : null,
  };
}

/**
 * Print-ready text-row labels for a validated batch, one entry per variant.
 *
 * The rows are composed dynamically: only configured rows appear, so an empty
 * optional row never prints and never reserves space. `gapsBefore[i]` is the
 * millimetres of space above printed row `i` (0 for the first row) — an
 * omitted row 2 makes row 3 follow row 1 using the row-1→row-2 spacing, and a
 * trailing omitted row leaves no gap. The preview and the print output share
 * this one list, so both use the same layout.
 */
export function buildVariantLabelPrintList(
  variants: readonly (VariantLabelVariant & { quantity: number })[],
  row1AttributeIds: readonly string[],
  row2AttributeId: string | null,
  row3AttributeId: string | null,
  spacing: VariantLabelSpacing = NO_SPACING,
): { id: string; rows: string[]; gapsBefore: number[]; quantity: number }[] {
  return variants.map((variant) => {
    const rows = buildVariantLabelRows(variant, row1AttributeIds, row2AttributeId, row3AttributeId);
    const textRows = [rows.row1, ...(rows.row2 !== null ? [rows.row2] : []), ...(rows.row3 !== null ? [rows.row3] : [])];
    const gapsBefore = [0];
    if (rows.row2 !== null) gapsBefore.push(spacing.row12Mm);
    if (rows.row3 !== null) gapsBefore.push(rows.row2 !== null ? spacing.row23Mm : spacing.row12Mm);
    return { id: variant.stockItemId, rows: textRows, gapsBefore, quantity: variant.quantity };
  });
}
