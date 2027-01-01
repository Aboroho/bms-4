/**
 * Variant label content rules.
 *
 * The printing settings decide how the two rows LOOK; this module decides what
 * they SAY. Row 1 is always the product's base SKU followed by zero or more
 * attribute values in the user's chosen order, single-space separated. Row 2
 * is exactly one attribute value, selected independently of row 1 — never
 * derived from it. Only real attribute data from the variant flows in here.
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
 * Configured attributes that are no longer available (deleted or deactivated
 * since the configuration was made) are reported separately and are never
 * printed; the caller is expected to drop them from the configuration.
 */
export function collectVariantLabelProblems(
  variants: readonly VariantLabelVariant[],
  row1AttributeIds: readonly string[],
  row2AttributeId: string | null,
  attributeNameById: ReadonlyMap<string, string>,
): string[] {
  const problems: string[] = [];
  const requiredIds = [...row1AttributeIds, ...(row2AttributeId ? [row2AttributeId] : [])];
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

/** Builds the exact two rows one variant prints with, assuming prior validation. */
export function buildVariantLabelRows(
  variant: VariantLabelVariant,
  row1AttributeIds: readonly string[],
  row2AttributeId: string,
): { row1: string; row2: string } {
  const row1 = variantLabelRow1(
    variant.baseSku,
    row1AttributeIds.map((id) => variantAttributeValue(variant, id) ?? ''),
  );
  return { row1, row2: variantAttributeValue(variant, row2AttributeId) ?? '' };
}

/** Print-ready text-row labels for a validated batch, one entry per variant. */
export function buildVariantLabelPrintList(
  variants: readonly (VariantLabelVariant & { quantity: number })[],
  row1AttributeIds: readonly string[],
  row2AttributeId: string,
): { id: string; rows: string[]; quantity: number }[] {
  return variants.map((variant) => {
    const rows = buildVariantLabelRows(variant, row1AttributeIds, row2AttributeId);
    return { id: variant.stockItemId, rows: [rows.row1, rows.row2], quantity: variant.quantity };
  });
}
