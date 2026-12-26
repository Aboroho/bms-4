/**
 * Selecting a product variant from its attributes, and the picture that goes
 * with it.
 *
 * Three separate interfaces do this job — the order-creation picker (desktop
 * and mobile), the Product Detail purchase panel and the Product List Add to
 * Cart dialog — and each one had grown its own slightly different rules. They
 * disagreed about which picture to show with a partial selection and about
 * which combinations could be picked at all. The rules live here once, as pure
 * functions over plain data, so all three behave identically and the behaviour
 * can be tested without a browser.
 *
 * The shape is deliberately minimal so each caller can map its own server read
 * model onto it without either side learning about the other.
 */

export type SelectionValue = {
  id: string;
  /** The image attached to THIS product's own attribute value, if any. */
  imageUrl?: string | null;
};

export type SelectionAxis = {
  attributeId: string;
  name?: string;
  values: SelectionValue[];
};

export type SelectionVariant = {
  id: string;
  sku?: string;
  /** Already the variant's EFFECTIVE image, resolved by the existing inheritance. */
  imageUrl?: string | null;
  /** False for a retired variant; those can never be selected. */
  isActive?: boolean;
  attributeValueIds: string[];
};

/** attributeId → chosen attribute value id. */
export type VariantSelection = Record<string, string>;

export type VariantSelectionInput = {
  axes: SelectionAxis[];
  variants: SelectionVariant[];
  /** The product's own base image, used until something better is known. */
  productImageUrl: string | null;
};

export function isSelectionComplete(axes: SelectionAxis[], picked: VariantSelection): boolean {
  return axes.length > 0 && axes.every((axis) => Boolean(picked[axis.attributeId]));
}

/** The chosen value for one axis, or undefined while nothing is chosen. */
export function pickedValue(axis: SelectionAxis, picked: VariantSelection): SelectionValue | undefined {
  const id = picked[axis.attributeId];
  return id ? axis.values.find((value) => value.id === id) : undefined;
}

/**
 * The one real variant the current selection names, or null.
 *
 * A combination that does not exist as a variant is never invented: it simply
 * does not resolve, and the caller shows it as unavailable.
 */
export function resolveSelectedVariant(input: VariantSelectionInput, picked: VariantSelection): SelectionVariant | null {
  const { axes, variants } = input;
  if (axes.length === 0) return null;
  if (!isSelectionComplete(axes, picked)) return null;
  const chosen = axes.map((axis) => picked[axis.attributeId]!);
  return (
    variants.find(
      (variant) =>
        variant.isActive !== false &&
        variant.attributeValueIds.length === chosen.length &&
        chosen.every((valueId) => variant.attributeValueIds.includes(valueId)),
    ) ?? null
  );
}

/** The variants that can actually be bought: active, and backed by a sellable unit. */
export function sellableVariants<T extends SelectionVariant & { sellable?: boolean }>(variants: T[]): T[] {
  return variants.filter((variant) => variant.isActive !== false && variant.sellable !== false);
}

/**
 * Which values of one axis may still be chosen, given what is already chosen on
 * the others. A value that no remaining real variant carries is not offered as
 * a dead end — impossible combinations stay unavailable rather than being
 * selectable and then silently failing to resolve.
 */
export function reachableValueIds(
  input: VariantSelectionInput,
  picked: VariantSelection,
  attributeId: string,
): Set<string> {
  const result = new Set<string>();
  const otherPicks = Object.entries(picked).filter(([id, valueId]) => id !== attributeId && Boolean(valueId));
  for (const variant of input.variants) {
    if (variant.isActive === false) continue;
    if (!otherPicks.every(([, valueId]) => variant.attributeValueIds.includes(valueId))) continue;
    for (const valueId of variant.attributeValueIds) result.add(valueId);
  }
  return result;
}

/**
 * Re-resolves a complete selection after ONE axis changes value — the rule an
 * already-picked order line needs when its attribute is edited in place.
 *
 * Unlike the picker (where an impossible combination simply stays unresolved
 * and unaddable), a line that already exists must always land on a real
 * variant. So the changed axis is fixed first; each remaining axis then keeps
 * its current value whenever a candidate variant still carries it, and only
 * when it cannot does that axis move — to the first of its values (in the
 * axis's own order) that a remaining candidate carries. The result is the
 * valid combination closest to what was there. Returns null when the new
 * value belongs to no candidate variant at all: the caller keeps the old
 * selection rather than silently landing on an unrelated variant.
 *
 * `input.variants` should already be narrowed to the buyable set by the
 * caller (see `sellableVariants`); inactive variants are additionally
 * skipped here so a retired combination can never resolve.
 */
export function resolveSelectionAfterChange(
  input: VariantSelectionInput,
  currentSelection: VariantSelection,
  attributeId: string,
  valueId: string,
): { selection: VariantSelection; variant: SelectionVariant } | null {
  const { axes, variants } = input;
  const axis = axes.find((candidate) => candidate.attributeId === attributeId);
  if (!axis || !axis.values.some((value) => value.id === valueId)) return null;

  let remaining = variants.filter(
    (variant) => variant.isActive !== false && variant.attributeValueIds.includes(valueId),
  );
  if (remaining.length === 0) return null;

  const selection: VariantSelection = { [attributeId]: valueId };
  for (const other of axes) {
    if (other.attributeId === attributeId) continue;
    const preferredId = currentSelection[other.attributeId];
    const preferred =
      preferredId && remaining.some((variant) => variant.attributeValueIds.includes(preferredId)) ? preferredId : undefined;
    const chosen =
      preferred ?? other.values.find((value) => remaining.some((variant) => variant.attributeValueIds.includes(value.id)))?.id;
    if (!chosen) return null;
    selection[other.attributeId] = chosen;
    remaining = remaining.filter((variant) => variant.attributeValueIds.includes(chosen));
    if (remaining.length === 0) return null;
  }

  const variant = resolveSelectedVariant(input, selection);
  return variant ? { selection, variant } : null;
}

/**
 * The picture to show for the current selection.
 *
 * 1. Nothing chosen yet → the product's own base image.
 * 2. A chosen attribute value that has an image of its own → that image, shown
 *    immediately even while other axes are still unchosen, so picking "Red"
 *    shows Red straight away.
 * 3. A complete selection that resolves a real variant → that variant's
 *    EFFECTIVE image, which the server already resolved through the existing
 *    inheritance rules.
 * 4. A chosen value with no image of its own never borrows a picture from some
 *    unrelated variant: the next chosen value that does have an image is used,
 *    and failing that the product image stands.
 * 5. Clearing or changing a value changes the answer immediately, because this
 *    is derived on every render rather than cached.
 */
export function selectionPreviewImage(
  input: VariantSelectionInput,
  picked: VariantSelection,
  selectedVariant: SelectionVariant | null,
): string | null {
  if (selectedVariant) return selectedVariant.imageUrl ?? input.productImageUrl;
  for (const axis of input.axes) {
    const value = pickedValue(axis, picked);
    if (value?.imageUrl) return value.imageUrl;
  }
  return input.productImageUrl;
}
