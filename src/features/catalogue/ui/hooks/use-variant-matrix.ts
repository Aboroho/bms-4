import * as React from 'react';
import { resolveVariantImage } from '@/features/catalogue/domain/image-inheritance';
import { toast } from 'sonner';
import { MAX_VARIANT_COMBINATIONS } from '@/features/catalogue/domain/constants';
import { can } from '@/lib/auth/authorize';

export type AttributeOption = {
  id: string;
  name: string;
  /** Whether this attribute can carry per-value photos (attribute image selector). */
  supportsImages?: boolean;
  values: Array<{ id: string; value: string }>;
};
export type VariantRow = {
  key: string;
  id?: string;
  sku: string;
  /** Immutable internal EAN-13 barcode (read-only, assigned by server). */
  barcode?: string | null;
  label: string;
  attributeValueIds: Record<string, string>;
  /** Empty means "inherit the product price" — not "zero". */
  sellingPrice: string;
  /** Empty means "inherit the product discount" unless `discountDisabled`. */
  discountPrice: string;
  discountDisabled: boolean;
  /** Empty means "inherit the product threshold". */
  lowStockThreshold: string;
  /** Current unit cost. Only written when the caller may edit costs. */
  cost: string;
  isActive: boolean;
  /** Variant-specific photo; falls back to the product image when empty. */
  imageUrl?: string;
  /**
   * A saved variant with historical or inventory references (order lines,
   * purchase lines, transfer lines, stock movements or a non-zero stock
   * balance). Protected variants can never be removed — the server deactivates
   * them instead — so the UI disables the remove action and explains why.
   * Deactivation (the Active toggle) stays available.
   */
  protected?: boolean;
  /** Concise reason shown when removal is blocked, e.g. "order history, stock on hand". */
  protectedReason?: string;
};

export function cartesian(
  axes: AttributeOption[],
  selected: Record<string, string[]>,
): Array<Record<string, string>> {
  const active = axes.filter((axis) => (selected[axis.id] ?? []).length > 0);
  if (active.length === 0) return [];
  return active.reduce<Array<Record<string, string>>>(
    (acc, axis) => {
      const next: Array<Record<string, string>> = [];
      for (const combination of acc) {
        for (const valueId of selected[axis.id]) {
          next.push({ ...combination, [axis.id]: valueId });
        }
      }
      return next;
    },
    [{}],
  );
}

export function skuFor(baseSku: string, label: string): string {
  const suffix = label
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 24);
  return `${baseSku || "SKU"}-${suffix || "VAR"}`;
}

/**
 * Variant builder.
 *
 * Three things this has to get right, because a wrong variant is expensive:
 *  - every generated row can be deleted, so a mistaken combination does not
 *    force the product type back to Regular;
 *  - a row's SKU keeps following the base SKU *until* someone types their own,
 *    at which point it is theirs and is never overwritten again;
 *  - each row can carry its own photo, because colour variants are exactly the
 *    case where one product photo is not enough.
 */

/**
 * Variant matrix state: selection, generated rows, bulk edits, SKU inheritance.
 */
export function useVariantMatrix({
  axes,
  baseSku,
  defaultPrice,
  initialRows,
  onChange,
  attributeImages = {},
  productImage = null
  }: {
axes: AttributeOption[];
  baseSku: string;
  defaultPrice: string;
  showCosts: boolean;
  initialRows: VariantRow[];
  onChange: (rows: VariantRow[]) => void;
  error?: string;
  /** attributeValueId -> photo, so a row can preview what it will inherit. */
  attributeImages?: Record<string, string>;
  /** The product's primary image, the last rung of the ladder. */
  productImage?: string | null;
  }) {
  const [selected, setSelected] = React.useState<Record<string, string[]>>(
    () => {
      const map: Record<string, string[]> = {};
      for (const row of initialRows) {
        for (const [attributeId, valueId] of Object.entries(
          row.attributeValueIds,
        )) {
          map[attributeId] = Array.from(
            new Set([...(map[attributeId] ?? []), valueId]),
          );
        }
      }
      return map;
    },
  );
  const [rows, setRows] = React.useState<VariantRow[]>(initialRows);
  // Which rows the user has given a SKU of their own (their edits win).
  const [customSkus, setCustomSkus] = React.useState<Set<string>>(
    () => new Set(initialRows.filter((row) => row.id).map((row) => row.key)),
  );
  const [bulkPrice, setBulkPrice] = React.useState("");
  const [bulkQuantity, setBulkQuantity] = React.useState("");
  /*
   * Multi-select for the bulk image action. Kept as a Set of row keys so a
   * selection survives rows being re-ordered, and cleared whenever the rows
   * themselves are rebuilt (the keys are new then, so a stale selection would
   * point at variants that no longer exist).
   */
  const [selectedRows, setSelectedRows] = React.useState<Set<string>>(new Set());

  const publish = (next: VariantRow[]) => {
    setRows(next);
    onChange(next);
  };

  /** A base-SKU change flows into every row that has not been renamed. */
  React.useEffect(() => {
    setRows((current) => {
      const next = current.map((row) =>
        customSkus.has(row.key)
          ? row
          : { ...row, sku: skuFor(baseSku, row.label) },
      );
      const changed = next.some(
        (row, index) => row.sku !== current[index]?.sku,
      );
      if (!changed) return current;
      onChange(next);
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseSku, customSkus]);

  const toggleValue = (attributeId: string, valueId: string) => {
    setSelected((previous) => {
      const current = previous[attributeId] ?? [];
      const next = current.includes(valueId)
        ? current.filter((id) => id !== valueId)
        : [...current, valueId];
      return { ...previous, [attributeId]: next };
    });
  };

  const generate = () => {
    // Regenerated rows get fresh keys, so any prior selection is meaningless.
    setSelectedRows(new Set());
    const combinations = cartesian(axes, selected);
    if (combinations.length > MAX_VARIANT_COMBINATIONS) {
      publish([]);
      return;
    }
    const nextRows: VariantRow[] = combinations.map((combination) => {
      const signature = Object.entries(combination)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([attributeId, valueId]) => `${attributeId}:${valueId}`)
        .join("|");
      const existing = rows.find(
        (row) =>
          Object.entries(row.attributeValueIds)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([attributeId, valueId]) => `${attributeId}:${valueId}`)
            .join("|") === signature,
      );
      const label = Object.entries(combination)
        .map(
          ([attributeId, valueId]) =>
            axes
              .find((axis) => axis.id === attributeId)
              ?.values.find((value) => value.id === valueId)?.value ?? "",
        )
        .join(" / ");
      return {
        key: signature,
        id: existing?.id,
        sku:
          existing && customSkus.has(existing.key)
            ? existing.sku
            : skuFor(baseSku, label),
        barcode: existing?.barcode ?? null,
        label,
        attributeValueIds: combination,
        // New rows inherit: an explicit copy of the product price would make
        // every variant look manually priced and freeze it on the next change.
        sellingPrice: existing?.sellingPrice ?? "",
        discountPrice: existing?.discountPrice ?? "",
        discountDisabled: existing?.discountDisabled ?? false,
        lowStockThreshold: existing?.lowStockThreshold ?? "",
        cost: existing?.cost ?? "",
        isActive: existing?.isActive ?? true,
        imageUrl: existing?.imageUrl,
        // Deletion protection travels with the saved variant row.
        protected: existing?.protected,
        protectedReason: existing?.protectedReason,
      };
    });

    /*
     * A protected variant (one with order/purchase/transfer/stock history)
     * must never disappear from the payload, even when its combination is
     * deselected above — the server would only deactivate it, and silently
     * dropping the row here would look like a deletion that never happened.
     * Such rows are kept (deactivated) and the user is told why.
     */
    const keptProtected = rows.filter(
      (row) => row.protected && !nextRows.some((next) => next.key === row.key),
    );
    if (keptProtected.length > 0) {
      nextRows.push(...keptProtected.map((row) => ({ ...row, isActive: false })));
      toast.info(
        `${keptProtected.length === 1 ? 'One variant has' : `${keptProtected.length} variants have`} history and cannot be removed — kept and deactivated instead.`,
      );
    }
    publish(nextRows);
  };

  const updateRow = (key: string, patch: Partial<VariantRow>) =>
    publish(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));

  const removeRow = (key: string) => {
    const row = rows.find((entry) => entry.key === key);
    if (row?.protected) {
      // Defence in depth: the button is disabled for protected rows, but a
      // protected variant must never leave the payload through any path.
      toast.error(
        `“${row.label || 'This variant'}” cannot be removed — it has ${row.protectedReason || 'historical or stock references'}. Deactivate it instead.`,
      );
      return;
    }
    publish(rows.filter((row) => row.key !== key));
  };

  /**
   * What this row will render when it has no photo of its own: its attribute
   * values' photos first, then the product image. Same ladder the server uses,
   * so the preview cannot disagree with what gets saved.
   */
  const inheritedImageFor = (row: VariantRow) =>
    resolveVariantImage({
      attributeValueIds: Object.values(row.attributeValueIds),
      attributeImages,
      productImage,
    });

  /** Applies one image to every selected variant and nothing else about them. */
  const applyImageToSelected = (url: string | null) => {
    // Clearing is deliberately not offered here: a bulk action that blanks
    // images is far easier to trigger by accident than one that sets them.
    if (!url || selectedRows.size === 0) return;
    publish(
      rows.map((row) =>
        selectedRows.has(row.key) ? { ...row, imageUrl: url } : row,
      ),
    );
    toast.success(
      `Image applied to ${selectedRows.size} variant${selectedRows.size === 1 ? "" : "s"}.`,
    );
  };

  const toggleRow = (key: string) =>
    setSelectedRows((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const allSelected = rows.length > 0 && selectedRows.size === rows.length;

  const applyAllPrice = (value: string) => {
    if (value === "") return;
    publish(rows.map((row) => ({ ...row, sellingPrice: value })));
  };

  const applyAllCost = (value: string) => {
    if (value === "") return;
    publish(rows.map((row) => ({ ...row, cost: value })));
  };

  const setAllActive = (isActive: boolean) =>
    publish(rows.map((row) => ({ ...row, isActive })));

  const activeAxes = axes.filter(
    (axis) => (selected[axis.id] ?? []).length > 0,
  );
  const combinationCount =
    activeAxes.length > 0 ? cartesian(axes, selected).length : 0;
  const activeCount = rows.filter((row) => row.isActive).length;

  return {
    /** Shown inside an empty price box: blank means inherit, not zero. */
    pricePlaceholder: defaultPrice ? `Inherit ${defaultPrice}` : 'Inherit product price',
    activeAxes,
    activeCount,
    allSelected,
    applyAllCost,
    applyAllPrice,
    applyImageToSelected,
    bulkPrice,
    bulkQuantity,
    combinationCount,
    customSkus,
    generate,
    inheritedImageFor,
    publish,
    removeRow,
    rows,
    selected,
    selectedRows,
    setAllActive,
    setBulkPrice,
    setBulkQuantity,
    setCustomSkus,
    setRows,
    setSelected,
    setSelectedRows,
    toggleRow,
    toggleValue,
    updateRow,
  };
}
