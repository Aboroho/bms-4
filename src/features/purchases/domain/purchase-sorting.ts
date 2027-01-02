/**
 * The one ordering rule for every product/variant list a purchase workflow
 * shows: creation, editing, purchase detail, and receiving.
 *
 * Base products sort by their base SKU (case-insensitive, numeric-aware);
 * variants group by their attribute values in the SAME attribute precedence
 * the variant generator used to build the SKU label — the product's attribute
 * axes ordered by `imagePriority ASC, attributeId ASC` (see
 * `syncProductAttributes` and the picker's `PRODUCT_ATTRIBUTE_IMAGE_ORDER`).
 * The first attribute always outranks every later attribute, values compare
 * case-insensitively with a natural (digit-aware) ordering, and the complete
 * SKU is the deterministic final tie-breaker. Products or variants without
 * attribute values (regular products, default variants) degrade gracefully:
 * with no precedence available the comparator falls back to the SKU alone,
 * which embeds the attribute values in generation precedence anyway.
 *
 * Pure and client-safe: no server imports, no Prisma at runtime.
 */

/** Case-insensitive numeric-aware (natural) comparison: `TS-2` < `TS-10`. */
export function compareNaturalIgnoreCase(a: string, b: string): number {
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  if (left === right) return 0;
  // Walk both strings, comparing letter runs lexicographically and digit runs
  // by numeric value, so embedded numbers order like humans expect.
  let index = 0;
  while (index < left.length && index < right.length) {
    const leftChar = left[index]!;
    const rightChar = right[index]!;
    const bothDigits = /\d/.test(leftChar) && /\d/.test(rightChar);
    if (bothDigits) {
      const leftDigits = /^\d+/.exec(left.slice(index))![0];
      const rightDigits = /^\d+/.exec(right.slice(index))![0];
      const numeric = Number(leftDigits) - Number(rightDigits);
      if (numeric !== 0) return numeric;
      // Same numeric value with different padding (03 vs 3): shorter first,
      // keeping the comparison a total order.
      if (leftDigits.length !== rightDigits.length) return leftDigits.length - rightDigits.length;
      index += leftDigits.length;
      continue;
    }
    if (leftChar !== rightChar) return leftChar < rightChar ? -1 : 1;
    index += 1;
  }
  if (left.length !== right.length) return left.length - right.length;
  return 0;
}

/** Any record carrying the base SKU (and optionally an id tie-breaker). */
export type PurchaseProductSortKey = { baseSku: string; id?: string };

/** Base products by base SKU ascending, case-insensitive and numeric-aware. */
export function comparePurchaseProducts<T extends PurchaseProductSortKey>(a: T, b: T): number {
  const bySku = compareNaturalIgnoreCase(a.baseSku, b.baseSku);
  if (bySku !== 0) return bySku;
  if (a.id && b.id) return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  return 0;
}

/** Sorts a copy of `products` by base SKU (never mutates the input). */
export function sortPurchaseProducts<T extends PurchaseProductSortKey>(products: readonly T[]): T[] {
  return [...products].sort(comparePurchaseProducts);
}

/** A variant's attribute value, tagged with the attribute that defines it. */
export type PurchaseVariantAttribute = { attributeId: string; value: string };

/** Anything needed to place one variant in the purchase ordering. */
export type PurchaseVariantSortKey = {
  sku: string;
  /** The variant's attribute values, in any input order. */
  attributes?: ReadonlyArray<PurchaseVariantAttribute>;
};

/**
 * The attribute precedence the variant generator used for SKU labels: the
 * product's attribute axes ordered by `imagePriority ASC, attributeId ASC`.
 * Accepts the catalogue's product-attribute rows directly; returns the ordered
 * attribute ids the variant comparator projects values onto.
 */
export function purchaseAttributePrecedence(
  productAttributes: ReadonlyArray<{ attributeId: string; imagePriority?: number }>,
): string[] {
  return [...productAttributes]
    .sort((left, right) => {
      const priority = (left.imagePriority ?? 0) - (right.imagePriority ?? 0);
      if (priority !== 0) return priority;
      return left.attributeId < right.attributeId ? -1 : left.attributeId > right.attributeId ? 1 : 0;
    })
    .map((attribute) => attribute.attributeId);
}

/**
 * Projects a variant's attributes into the precedence order; a variant with
 * no value for an axis yields null, which sorts AFTER any present value on
 * that axis (real combinations first, degenerate/default variants last).
 */
function orderedValues(variant: PurchaseVariantSortKey, precedence: ReadonlyArray<string>): Array<string | null> {
  if (precedence.length === 0) return [];
  const byAttribute = new Map((variant.attributes ?? []).map((attribute) => [attribute.attributeId, attribute.value]));
  return precedence.map((attributeId) => byAttribute.get(attributeId) ?? null);
}

/**
 * The variant comparison: attribute values axis by axis in generation
 * precedence (first attribute outranks every later one), then the complete
 * SKU as the deterministic final tie-breaker. Without a precedence the
 * comparison degrades to the SKU alone.
 */
export function comparePurchaseVariants<T extends PurchaseVariantSortKey>(
  a: T,
  b: T,
  precedence: ReadonlyArray<string> = [],
): number {
  const aValues = orderedValues(a, precedence);
  const bValues = orderedValues(b, precedence);
  for (let index = 0; index < aValues.length; index += 1) {
    const aMissing = aValues[index] === null;
    const bMissing = bValues[index] === null;
    if (aMissing !== bMissing) return aMissing ? 1 : -1;
    if (!aMissing) {
      const compared = compareNaturalIgnoreCase(aValues[index]!, bValues[index]!);
      if (compared !== 0) return compared;
    }
  }
  return compareNaturalIgnoreCase(a.sku, b.sku);
}

/** Sorts a copy of `variants` into the purchase variant order. */
export function sortPurchaseVariants<T extends PurchaseVariantSortKey>(
  variants: readonly T[],
  precedence: ReadonlyArray<string> = [],
): T[] {
  return [...variants].sort((left, right) => comparePurchaseVariants(left, right, precedence));
}

/** A whole product carries its own axes, so one call sorts the whole shape. */
export type PurchaseSortableProduct<V extends PurchaseVariantSortKey = PurchaseVariantSortKey> = PurchaseProductSortKey & {
  /** The product's attribute axes (any order); enables variant ordering. */
  attributes?: ReadonlyArray<{ attributeId: string; imagePriority?: number }>;
  variants: ReadonlyArray<V>;
};

/**
 * A flat purchase line: one product sort key + one variant sort key on the
 * same record (exactly what a PurchaseLine snapshot carries), plus the
 * product's axes for the variant precedence.
 */
export type PurchaseLineSortKey = PurchaseProductSortKey & PurchaseVariantSortKey & {
  productAttributes?: ReadonlyArray<{ attributeId: string; imagePriority?: number }>;
};

/**
 * Flat-line comparison: product first (base SKU — unique per product, so no
 * id tie-break is wanted here: a flat line's `id` is the LINE's id, which
 * must never decide the product order), then variant placement.
 */
export function comparePurchaseLines<T extends PurchaseLineSortKey>(a: T, b: T): number {
  const bySku = compareNaturalIgnoreCase(a.baseSku, b.baseSku);
  if (bySku !== 0) return bySku;
  return comparePurchaseVariants(a, b, purchaseAttributePrecedence(a.productAttributes ?? []));
}

/**
 * Sorts a copy of a FLAT line list (e.g. a purchase's lines across products)
 * into the shared purchase order: base products by base SKU, each product's
 * lines by generation attribute precedence, full SKU as final tie-break.
 */
export function sortPurchaseLines<T extends PurchaseLineSortKey>(lines: readonly T[]): T[] {
  return [...lines].sort(comparePurchaseLines);
}

/**
 * Sorts a copy of whole products (by base SKU) and, within each product, its
 * variants (by attribute precedence derived from the product's axes). This is
 * the single entry point every purchase surface uses so data loaded from the
 * server and products added through the picker share one order.
 */
export function sortPurchaseDraft<T extends PurchaseSortableProduct>(products: readonly T[]): T[] {
  return sortPurchaseProducts(products).map((product) => ({
    ...product,
    variants: sortPurchaseVariants(product.variants, purchaseAttributePrecedence(product.attributes ?? [])),
  }));
}
