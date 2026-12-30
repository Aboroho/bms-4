import * as React from 'react';
import { resolveVariantImage } from '@/features/catalogue/domain/image-inheritance';
import { toast } from 'sonner';
import { MAX_VARIANT_COMBINATIONS } from '@/features/catalogue/domain/constants';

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
  /**
   * The row's barcode. Empty/new rows: blank means the server generates one on
   * save; a typed 13-digit EAN-13 is submitted as a manual barcode. Saved rows
   * are prefilled with the assigned code — an UNCHANGED value keeps it, and a
   * changed value is an explicit replacement (the form asks for confirmation
   * and the server re-validates format, uniqueness and the variant/stock-item
   * pair). Clearing the field never erases an assigned barcode.
   */
  barcode?: string | null;
  /** The variant carries an assigned barcode (on the variant or its stock item). */
  hasBarcode?: boolean;
  /** The saved variant is hidden (deselected while carrying a barcode). */
  hidden?: boolean;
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

/** Stable combination identity: sorted `attributeId:valueId` pairs. */
export function combinationSignature(combination: Record<string, string>): string {
  return Object.entries(combination)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([attributeId, valueId]) => `${attributeId}:${valueId}`)
    .join("|");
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
  productImage = null,
  hiddenRows: initialHiddenRows = [],
  initialSelection,
  onSelectionChange,
  onRestoreHidden,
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
  /**
   * Saved variants that are hidden (deselected while carrying an assigned
   * barcode). They are never part of the generated matrix; their combinations
   * are never recreated, and they can be restored without losing identity.
   */
  hiddenRows?: VariantRow[];
  /**
   * The persisted per-attribute value selection (generation subset). When
   * present it restores the user's exact saved choices; without it the
   * selection is derived from the rows as before.
   */
  initialSelection?: Record<string, string[]>;
  /** Notified whenever the selection changes, so the form can persist it. */
  onSelectionChange?: (selection: Record<string, string[]>) => void;
  /** Notified when a hidden variant is restored, so the form drops its copy. */
  onRestoreHidden?: (row: VariantRow) => void;
  }) {
  const [selected, setSelected] = React.useState<Record<string, string[]>>(
    () => {
      if (initialSelection) {
        // Restore the persisted subset, but never lose a value an existing row
        // uses: a kept (protected/hidden) variant may reference a deselected
        // value, and the matrix must still be able to represent that row.
        const map: Record<string, string[]> = {};
        for (const [attributeId, valueIds] of Object.entries(initialSelection)) {
          map[attributeId] = [...valueIds];
        }
        for (const row of initialRows) {
          for (const [attributeId, valueId] of Object.entries(row.attributeValueIds)) {
            if (!(map[attributeId] ?? []).includes(valueId)) {
              map[attributeId] = [...(map[attributeId] ?? []), valueId];
            }
          }
        }
        return map;
      }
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
  const [hiddenRows, setHiddenRows] = React.useState<VariantRow[]>(initialHiddenRows);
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
      const value = { ...previous, [attributeId]: next };
      onSelectionChange?.(value);
      return value;
    });
  };

  /** Replaces one axis' whole selected set (the multi-select's onChange). */
  const setAxisSelection = (attributeId: string, valueIds: string[]) => {
    setSelected((previous) => {
      const value = { ...previous, [attributeId]: valueIds };
      onSelectionChange?.(value);
      return value;
    });
  };

  /**
   * Restores a hidden variant into the matrix WITHOUT creating a new identity:
   * the row keeps its id, barcode, SKU and pricing, and re-enters the payload
   * exactly as it was saved. The server clears the hidden flag on save.
   */
  const restoreHidden = (key: string) => {
    const row = hiddenRows.find((entry) => entry.key === key);
    if (!row) return;
    setHiddenRows((current) => current.filter((entry) => entry.key !== key));
    setCustomSkus((current) => new Set(current).add(key));
    // Selection gains the row's values so the combination is represented.
    setSelected((previous) => {
      const next = { ...previous };
      for (const [attributeId, valueId] of Object.entries(row.attributeValueIds)) {
        next[attributeId] = Array.from(new Set([...(next[attributeId] ?? []), valueId]));
      }
      onSelectionChange?.(next);
      return next;
    });
    publish([...rows, { ...row, hidden: false, isActive: true }]);
    onRestoreHidden?.(row);
  };

  const generate = () => {
    // Regenerated rows get fresh keys, so any prior selection is meaningless.
    setSelectedRows(new Set());
    const combinations = cartesian(axes, selected);
    if (combinations.length > MAX_VARIANT_COMBINATIONS) {
      publish([]);
      return;
    }
    /*
     * Hidden combinations are recognised by their stable signature and NEVER
     * recreated as new visible rows — not with a new id, not with a new
     * barcode. They come back only through an explicit restore.
     */
    const hiddenSignatures = new Set(hiddenRows.map((row) => combinationSignature(row.attributeValueIds)));
    const skippedHidden = combinations.filter((combination) => hiddenSignatures.has(combinationSignature(combination))).length;
    const visibleCombinations = combinations.filter((combination) => !hiddenSignatures.has(combinationSignature(combination)));
    const nextRows: VariantRow[] = visibleCombinations.map((combination) => {
      const signature = combinationSignature(combination);
      const existing = rows.find((row) => combinationSignature(row.attributeValueIds) === signature);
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
    if (skippedHidden > 0) {
      toast.info(
        `${skippedHidden === 1 ? 'One hidden combination was' : `${skippedHidden} hidden combinations were`} not recreated — restore them from the hidden variants section.`,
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
    if (row?.hasBarcode) {
      // Removing a barcode-bearing variant HIDES it on save (never deletes):
      // the printed labels still exist. It keeps its id, barcode and stock
      // item and can be restored from the hidden section.
      toast.info(
        `“${row.label || 'This variant'}” will be hidden when you save — it has an assigned barcode, so it is kept (with its code) and only hidden. Restore it any time.`,
      );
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
  const hiddenSignatures = new Set(hiddenRows.map((row) => combinationSignature(row.attributeValueIds)));
  const combinationCount =
    activeAxes.length > 0
      ? cartesian(axes, selected).filter((combination) => !hiddenSignatures.has(combinationSignature(combination))).length
      : 0;
  const activeCount = rows.filter((row) => row.isActive).length;

  return {
    /** Shown inside an empty price box: blank means inherit, not zero. */
    pricePlaceholder: defaultPrice ? `Inherit ${defaultPrice}` : 'Inherit product price',
    activeAxes,
    activeCount,
    allSelected,
    hiddenRows,
    restoreHidden,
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
    setAxisSelection,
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
