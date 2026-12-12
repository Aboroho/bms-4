"use client";

import * as React from "react";
import { RefreshCw, Square, SquareCheck, Trash2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { ImagePicker } from "@/components/shared/image-picker";
import { resolveVariantImage } from "@/features/catalogue/image-inheritance";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import {
  MAX_VARIANT_COMBINATIONS,
  DEFAULT_VARIANT_LABEL,
} from "@/features/catalogue/constants";

export type AttributeOption = {
  id: string;
  name: string;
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
  sellingPrice: string;
  purchaseCost: string;
  isActive: boolean;
  /** Variant-specific photo; falls back to the product image when empty. */
  imageUrl?: string;
};

function cartesian(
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

function skuFor(baseSku: string, label: string): string {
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
export function VariantMatrix({
  axes,
  baseSku,
  defaultPrice,
  showCosts,
  initialRows,
  onChange,
  error,
  attributeImages = {},
  productImage = null,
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
        sellingPrice: existing?.sellingPrice ?? defaultPrice,
        purchaseCost: existing?.purchaseCost ?? "",
        isActive: existing?.isActive ?? true,
        imageUrl: existing?.imageUrl,
      };
    });
    publish(nextRows);
  };

  const updateRow = (key: string, patch: Partial<VariantRow>) =>
    publish(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));

  const removeRow = (key: string) =>
    publish(rows.filter((row) => row.key !== key));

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
    publish(rows.map((row) => ({ ...row, purchaseCost: value })));
  };

  const setAllActive = (isActive: boolean) =>
    publish(rows.map((row) => ({ ...row, isActive })));

  const activeAxes = axes.filter(
    (axis) => (selected[axis.id] ?? []).length > 0,
  );
  const combinationCount =
    activeAxes.length > 0 ? cartesian(axes, selected).length : 0;
  const activeCount = rows.filter((row) => row.isActive).length;

  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-lg border p-3">
        <p className="text-sm font-medium">Variant options</p>
        {axes.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No product attributes are configured. Create attributes (e.g.
            Colour, Size) in Catalog Settings to build variant combinations, or
            save the product with a single{" "}
            <Badge variant="outline">{DEFAULT_VARIANT_LABEL}</Badge> variant.
          </p>
        ) : (
          axes.map((axis) => (
            <div key={axis.id} className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">
                {axis.name}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {axis.values.map((value) => {
                  const isSelected = (selected[axis.id] ?? []).includes(
                    value.id,
                  );
                  return (
                    <button
                      key={value.id}
                      type="button"
                      onClick={() => toggleValue(axis.id, value.id)}
                      aria-pressed={isSelected}
                      className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                        isSelected
                          ? "border-primary bg-primary text-primary-foreground"
                          : "bg-background hover:bg-accent"
                      }`}
                    >
                      {value.value}
                    </button>
                  );
                })}
              </div>
            </div>
          ))
        )}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={generate}
            disabled={activeAxes.length === 0}
          >
            <RefreshCw className="size-3.5" />{" "}
            {rows.length > 0 ? "Regenerate variants" : "Generate variants"}
          </Button>
          <span
            className={`text-xs ${combinationCount > MAX_VARIANT_COMBINATIONS ? "font-medium text-destructive" : "text-muted-foreground"}`}
          >
            {combinationCount} combination(s){" "}
            {combinationCount > MAX_VARIANT_COMBINATIONS
              ? `— max ${MAX_VARIANT_COMBINATIONS}`
              : ""}
          </span>
        </div>
      </div>

      {error ? (
        <p className="text-xs font-medium text-destructive" role="alert">
          {error}
        </p>
      ) : null}

      {rows.length > 0 ? (
        <div className="space-y-2">
          {/* Bulk actions: applied to every generated row at once. */}
          <div className="flex flex-wrap items-end gap-2 rounded-lg border bg-muted/20 p-2">
            <span className="text-xs font-medium text-muted-foreground">
              Set for all {rows.length} variants:
            </span>
            <label className="flex items-center gap-1 text-xs text-muted-foreground">
              Price
              <Input
                value={bulkPrice}
                onChange={(event) =>
                  setBulkPrice(event.target.value.replace(/[^\d.]/g, ""))
                }
                inputMode="decimal"
                placeholder={defaultPrice || "0"}
                className="h-7 w-20 text-right tabular-nums"
                aria-label="Set all selling prices"
              />
            </label>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="h-7 text-xs"
              disabled={bulkPrice === ""}
              onClick={() => applyAllPrice(bulkPrice)}
            >
              Apply
            </Button>
            {showCosts ? (
              <>
                <label className="flex items-center gap-1 text-xs text-muted-foreground">
                  Cost
                  <Input
                    value={bulkQuantity}
                    onChange={(event) =>
                      setBulkQuantity(event.target.value.replace(/[^\d.]/g, ""))
                    }
                    inputMode="decimal"
                    placeholder="optional"
                    className="h-7 w-20 text-right tabular-nums"
                    aria-label="Set all purchase costs"
                  />
                </label>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="h-7 text-xs"
                  disabled={bulkQuantity === ""}
                  onClick={() => applyAllCost(bulkQuantity)}
                >
                  Apply
                </Button>
              </>
            ) : null}
            {/*
              Bulk image: pick the variants you mean on the left, then choose one
              image for all of them. Only imageUrl is touched, so prices, SKUs and
              active flags on those rows are left exactly as they were.
            */}
            <div className="flex items-center gap-1 text-xs text-muted-foreground">
              Image for{" "}
              <span className="font-medium text-foreground">
                {selectedRows.size === 0 ? "selected" : `${selectedRows.size} selected`}
              </span>
              <ImagePicker
                value={null}
                onChange={applyImageToSelected}
                label="selected variants"
                size="sm"
                disabled={selectedRows.size === 0}
              />
            </div>
            <div className="ml-auto flex items-center gap-1">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => setAllActive(true)}
              >
                <SquareCheck className="size-3.5" /> Activate all
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => setAllActive(false)}
              >
                <Square className="size-3.5" /> Deactivate all
              </Button>
            </div>
          </div>

          {/*
           * Phones get cards, for the same reason as the inventory table: eight
           * columns of inputs cannot be read across 288px, and scrolling a form
           * sideways loses the label of whatever is being typed. The card keeps
           * every control the row has — selection, image, SKU, both prices,
           * active and delete — and the scroller remains for tablets, where a
           * side-by-side row still beats a card.
           */}
          <div className="space-y-2 md:hidden">
            {rows.map((row) => (
              <div key={row.key} className="space-y-2 rounded-lg border bg-card p-2.5">
                <div className="flex items-start gap-2">
                  <label className="flex size-11 shrink-0 cursor-pointer items-center justify-center">
                    <Checkbox
                      checked={selectedRows.has(row.key)}
                      onCheckedChange={() => toggleRow(row.key)}
                      aria-label={`Select ${row.label || DEFAULT_VARIANT_LABEL}`}
                    />
                  </label>
                  <div className="flex items-center gap-1">
                    <ImagePicker
                      value={row.imageUrl}
                      onChange={(url) => updateRow(row.key, { imageUrl: url ?? undefined })}
                      label={`variant ${row.label || DEFAULT_VARIANT_LABEL}`}
                      size="sm"
                    />
                    {!row.imageUrl && inheritedImageFor(row) ? (
                      <span className="relative" title="Inherited from the attribute or product image">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={inheritedImageFor(row)!} alt="" className="size-9 rounded border object-cover opacity-40" />
                        <span className="absolute inset-0 flex items-center justify-center text-[9px] font-medium uppercase tracking-wide text-foreground/70">
                          auto
                        </span>
                      </span>
                    ) : null}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm font-medium">{row.label || DEFAULT_VARIANT_LABEL}</p>
                    <label className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                      <input
                        type="checkbox"
                        checked={row.isActive}
                        onChange={(event) => updateRow(row.key, { isActive: event.target.checked })}
                        aria-label={`Active for ${row.label}`}
                        className="size-4 accent-primary"
                      />
                      Active
                    </label>
                  </div>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    onClick={() => removeRow(row.key)}
                    aria-label={`Delete variant ${row.label}`}
                    title="Delete this variant"
                    className="shrink-0 text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
                <label className="block space-y-1">
                  <span className="text-[11px] uppercase tracking-wide text-muted-foreground">SKU</span>
                  <Input
                    value={row.sku}
                    onChange={(event) => {
                      setCustomSkus((current) => new Set(current).add(row.key));
                      updateRow(row.key, { sku: event.target.value.toUpperCase() });
                    }}
                    className="h-9 font-mono text-xs"
                    aria-label={`SKU for ${row.label}`}
                  />
                </label>
                {row.barcode ? (
                  <div className="space-y-1">
                    <span className="text-[11px] uppercase tracking-wide text-muted-foreground">Barcode (EAN-13)</span>
                    <p className="rounded-md border bg-muted/30 px-2.5 py-2 font-mono text-xs tabular-nums text-foreground">{row.barcode}</p>
                  </div>
                ) : row.id ? (
                  <div className="space-y-1">
                    <span className="text-[11px] uppercase tracking-wide text-muted-foreground">Barcode (EAN-13)</span>
                    <p className="text-xs text-muted-foreground">Not assigned yet (run barcode backfill).</p>
                  </div>
                ) : null}
                <div className="grid grid-cols-2 gap-2">
                  <label className="block space-y-1">
                    <span className="text-[11px] uppercase tracking-wide text-muted-foreground">Selling price</span>
                    <Input
                      value={row.sellingPrice}
                      onChange={(event) => updateRow(row.key, { sellingPrice: event.target.value })}
                      inputMode="decimal"
                      className="h-9 text-right tabular-nums"
                      aria-label={`Selling price for ${row.label}`}
                    />
                  </label>
                  {showCosts ? (
                    <label className="block space-y-1">
                      <span className="text-[11px] uppercase tracking-wide text-muted-foreground">Purchase cost</span>
                      <Input
                        value={row.purchaseCost}
                        onChange={(event) => updateRow(row.key, { purchaseCost: event.target.value })}
                        inputMode="decimal"
                        className="h-9 text-right tabular-nums"
                        aria-label={`Purchase cost for ${row.label}`}
                      />
                    </label>
                  ) : null}
                </div>
                {row.id || customSkus.has(row.key) ? null : (
                  <p className="text-[10px] text-muted-foreground">SKU follows the base SKU</p>
                )}
              </div>
            ))}
          </div>

          <div className="hidden overflow-x-auto rounded-lg border md:block">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="w-10 px-3 py-2">
                    <Checkbox
                      checked={allSelected}
                      onCheckedChange={(checked) =>
                        setSelectedRows(
                          checked === true ? new Set(rows.map((row) => row.key)) : new Set(),
                        )
                      }
                      aria-label={
                        allSelected ? "Deselect all variants" : "Select all variants"
                      }
                    />
                  </th>
                  <th className="px-3 py-2">Image</th>
                  <th className="px-3 py-2">Variant</th>
                  <th className="px-3 py-2">SKU</th>
                  <th className="px-3 py-2">Barcode</th>
                  <th className="px-3 py-2">Selling price</th>
                  {showCosts ? (
                    <th className="px-3 py-2">Purchase cost</th>
                  ) : null}
                  <th className="px-3 py-2">Active</th>
                  <th className="w-10 px-3 py-2">
                    <span className="sr-only">Remove</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((row) => (
                  <tr key={row.key}>
                    <td className="px-3 py-2">
                      <Checkbox
                        checked={selectedRows.has(row.key)}
                        onCheckedChange={() => toggleRow(row.key)}
                        aria-label={`Select ${row.label || DEFAULT_VARIANT_LABEL}`}
                      />
                    </td>
                    <td className="px-3 py-2">
                      {/*
                        One picker for upload and URL, shared with every other
                        image slot. When the row has no photo of its own the
                        inherited one is shown greyed, so the row still shows what
                        it will actually display without pretending to own it.
                      */}
                      <div className="flex items-center gap-1">
                        <ImagePicker
                          value={row.imageUrl}
                          onChange={(url) =>
                            updateRow(row.key, { imageUrl: url ?? undefined })
                          }
                          label={`variant ${row.label || DEFAULT_VARIANT_LABEL}`}
                          size="sm"
                        />
                        {!row.imageUrl && inheritedImageFor(row) ? (
                          <span
                            className="relative"
                            title="Inherited from the attribute or product image"
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={inheritedImageFor(row)!}
                              alt=""
                              className="size-9 rounded border object-cover opacity-40"
                            />
                            <span className="absolute inset-0 flex items-center justify-center text-[9px] font-medium uppercase tracking-wide text-foreground/70">
                              auto
                            </span>
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-3 py-2 font-medium">
                      {row.label || DEFAULT_VARIANT_LABEL}
                    </td>
                    <td className="px-3 py-2">
                      <Input
                        value={row.sku}
                        onChange={(event) => {
                          setCustomSkus((current) =>
                            new Set(current).add(row.key),
                          );
                          updateRow(row.key, {
                            sku: event.target.value.toUpperCase(),
                          });
                        }}
                        className="h-8 w-[190px] font-mono text-xs"
                        aria-label={`SKU for ${row.label}`}
                      />
                      {row.id ? null : customSkus.has(row.key) ? null : (
                        <p className="mt-0.5 text-[10px] text-muted-foreground">
                          follows the base SKU
                        </p>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {row.barcode ? (
                        <span className="font-mono text-xs tabular-nums text-muted-foreground" title="Immutable internal EAN-13 barcode">{row.barcode}</span>
                      ) : (
                        <span className="text-xs text-muted-foreground">{row.id ? 'Pending backfill' : 'Auto on save'}</span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <Input
                        value={row.sellingPrice}
                        onChange={(event) =>
                          updateRow(row.key, {
                            sellingPrice: event.target.value,
                          })
                        }
                        inputMode="decimal"
                        className="h-8 w-24 text-right tabular-nums"
                        aria-label={`Selling price for ${row.label}`}
                      />
                    </td>
                    {showCosts ? (
                      <td className="px-3 py-2">
                        <Input
                          value={row.purchaseCost}
                          onChange={(event) =>
                            updateRow(row.key, {
                              purchaseCost: event.target.value,
                            })
                          }
                          inputMode="decimal"
                          className="h-8 w-24 text-right tabular-nums"
                          aria-label={`Purchase cost for ${row.label}`}
                        />
                      </td>
                    ) : null}
                    <td className="px-3 py-2">
                      <input
                        type="checkbox"
                        checked={row.isActive}
                        onChange={(event) =>
                          updateRow(row.key, { isActive: event.target.checked })
                        }
                        aria-label={`Active for ${row.label}`}
                        className="size-4 accent-primary"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        onClick={() => removeRow(row.key)}
                        aria-label={`Delete variant ${row.label}`}
                        title="Delete this variant"
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            {activeCount} of {rows.length} variants active. Deleting a row only
            removes it from this save; a saved variant that already traded stock
            is deactivated instead of deleted.
          </p>
        </div>
      ) : null}
    </div>
  );
}
