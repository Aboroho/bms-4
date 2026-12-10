"use client";

import * as React from "react";
import {
  ImagePlus,
  Loader2,
  RefreshCw,
  Square,
  SquareCheck,
  Trash2,
} from "lucide-react";
import { Input } from "@/components/ui/input";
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
}: {
  axes: AttributeOption[];
  baseSku: string;
  defaultPrice: string;
  showCosts: boolean;
  initialRows: VariantRow[];
  onChange: (rows: VariantRow[]) => void;
  error?: string;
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
  const [uploadingKey, setUploadingKey] = React.useState<string | null>(null);
  const [bulkPrice, setBulkPrice] = React.useState("");
  const [bulkQuantity, setBulkQuantity] = React.useState("");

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

  const uploadRowImage = async (key: string, files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploadingKey(key);
    try {
      const body = new FormData();
      body.append("file", files[0]!);
      const response = await fetch("/api/uploads", { method: "POST", body });
      const payload = (await response.json()) as {
        url?: string;
        error?: string;
      };
      if (!response.ok || !payload.url) {
        toast.error(payload.error ?? "Upload failed.");
        return;
      }
      updateRow(key, { imageUrl: payload.url });
    } finally {
      setUploadingKey(null);
    }
  };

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

          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">Image</th>
                  <th className="px-3 py-2">Variant</th>
                  <th className="px-3 py-2">SKU</th>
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
                      <div className="flex items-center gap-1">
                        {row.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={row.imageUrl}
                            alt=""
                            className="size-9 rounded border object-cover"
                          />
                        ) : null}
                        <label
                          className="flex size-9 cursor-pointer items-center justify-center rounded border border-dashed text-muted-foreground hover:bg-accent"
                          title={
                            row.imageUrl
                              ? "Replace image"
                              : "Add an image for this variant"
                          }
                        >
                          {uploadingKey === row.key ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <ImagePlus className="size-3.5" />
                          )}
                          <span className="sr-only">Image for {row.label}</span>
                          <input
                            type="file"
                            accept="image/*"
                            className="sr-only"
                            onChange={(event) =>
                              void uploadRowImage(row.key, event.target.files)
                            }
                            disabled={uploadingKey === row.key}
                          />
                        </label>
                        {row.imageUrl ? (
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            className="size-7"
                            onClick={() =>
                              updateRow(row.key, { imageUrl: undefined })
                            }
                            aria-label={`Remove image for ${row.label}`}
                          >
                            <Trash2 className="size-3" />
                          </Button>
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
