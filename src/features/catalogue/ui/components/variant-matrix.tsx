"use client";
import { PreviewableImage } from '@/components/shared/image-preview';

import { ArchiveRestore, EyeOff, RefreshCw, Square, SquareCheck, Trash2 } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { ImagePicker } from '@/components/shared/image-picker';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { MultiSelect } from '@/components/ui/multi-select';
import { manualBarcodeFieldError } from '@/lib/barcode-format';
import { MAX_VARIANT_COMBINATIONS, DEFAULT_VARIANT_LABEL } from '@/features/catalogue/domain/constants';

import { useVariantMatrix } from '@/features/catalogue/ui/hooks/use-variant-matrix';
import type { AttributeOption, VariantRow } from '@/features/catalogue/ui/hooks/use-variant-matrix';
export type { AttributeOption, VariantRow } from '@/features/catalogue/ui/hooks/use-variant-matrix';

/** The concise explanation shown wherever a protected variant's removal is blocked. */
export function protectedVariantMessage(row: Pick<VariantRow, 'protectedReason'>): string {
  return `Cannot remove — this variant has ${row.protectedReason || 'order, purchase, transfer or stock history'}. Deactivate it instead (untick Active).`;
}


/** Variant builder matrix (delegates state to useVariantMatrix). */
export function VariantMatrix({
  axes,
  baseSku,
  defaultPrice,
  showCosts,
  initialRows,
  onChange,
  error,
  attributeImages,
  productImage,
  hiddenRows,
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
  /** Saved variants currently hidden (deselected while carrying a barcode). */
  hiddenRows?: VariantRow[];
  /** The persisted per-attribute value selection to restore. */
  initialSelection?: Record<string, string[]>;
  /** Notified on every selection change so the form persists the exact subset. */
  onSelectionChange?: (selection: Record<string, string[]>) => void;
  /** Notified when a hidden variant is restored into the matrix. */
  onRestoreHidden?: (row: VariantRow) => void;
  }) {
  const api = useVariantMatrix({
    axes,
    baseSku,
    defaultPrice,
    showCosts,
    initialRows,
    onChange,
    error,
    attributeImages,
    productImage,
    hiddenRows,
    initialSelection,
    onSelectionChange,
    onRestoreHidden,
  });
  const {
    activeAxes,
    activeCount,
    allSelected,
    hiddenRows: hidden,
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
    pricePlaceholder,
    removeRow,
    rows,
    selected,
    selectedRows,
    setAllActive,
    setBulkPrice,
    setAxisSelection,
    setBulkQuantity,
    setCustomSkus,
    setSelectedRows,
    toggleRow,
    updateRow,
  } = api;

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
              {/* Searchable multi-select: search, toggle, remove chips —
                  replacing the old select-all-pills block. Axis selection and
                  value selection stay separate concerns. */}
              <MultiSelect
                value={selected[axis.id] ?? []}
                options={axis.values.map((value) => ({ id: value.id, label: value.value }))}
                onChange={(next) => setAxisSelection(axis.id, next)}
                placeholder={`Select ${axis.name.toLowerCase()} values`}
                searchPlaceholder={`Search ${axis.name.toLowerCase()}…`}
                noOptionsMessage="This attribute has no values yet."
                emptyMessage="No values match that search."
                ariaLabel={`Select values for ${axis.name}`}
              />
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
                    aria-label="Set the current cost for all"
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
                        <PreviewableImage src={inheritedImageFor(row)} alt={`${row.label || DEFAULT_VARIANT_LABEL} inherited image`} className="size-9 rounded opacity-40" />
                        <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs font-medium uppercase tracking-wide text-foreground/70">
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
                    disabled={row.protected}
                    aria-label={row.protected ? `Cannot delete variant ${row.label}` : `Delete variant ${row.label}`}
                    title={row.protected ? protectedVariantMessage(row) : 'Delete this variant'}
                    className="shrink-0 text-muted-foreground hover:text-destructive disabled:opacity-40"
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
                {row.protected ? (
                  <p className="rounded-md bg-muted/50 p-2 text-xs text-muted-foreground" role="note">
                    {protectedVariantMessage(row)}
                  </p>
                ) : null}
                <label className="block space-y-1">
                  <span className="text-xs uppercase tracking-wide text-muted-foreground">SKU</span>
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
                <div className="space-y-1">
                  <span className="text-xs uppercase tracking-wide text-muted-foreground">Barcode (EAN-13)</span>
                  <Input
                    value={row.barcode ?? ''}
                    onChange={(event) => updateRow(row.key, { barcode: event.target.value.replace(/\D/g, '').slice(0, 13) })}
                    inputMode="numeric"
                    placeholder={row.hasBarcode ? row.barcode ?? '' : 'Auto on save'}
                    className="font-mono text-xs tabular-nums"
                    aria-label={`Barcode for ${row.label}`}
                  />
                  {row.barcode && manualBarcodeFieldError(row.barcode) ? (
                    <p className="text-xs font-medium text-destructive" role="alert">{manualBarcodeFieldError(row.barcode)}</p>
                  ) : null}
                  <p className="text-xs text-muted-foreground">
                    {row.hasBarcode
                      ? 'Assigned — leave unchanged to keep it; changing it asks for confirmation and hides nothing.'
                      : 'Leave blank to generate one automatically.'}
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <label className="block space-y-1">
                    <span className="text-xs uppercase tracking-wide text-muted-foreground">Selling price</span>
                    <Input
                      value={row.sellingPrice}
                      onChange={(event) => updateRow(row.key, { sellingPrice: event.target.value })}
                      inputMode="decimal"
                      className="h-9 text-right tabular-nums"
                      placeholder={pricePlaceholder}
                      aria-label={`Selling price for ${row.label}`}
                    />
                  </label>
                  {showCosts ? (
                    <label className="block space-y-1">
                      <span className="text-xs uppercase tracking-wide text-muted-foreground">Unit cost</span>
                      <Input
                        value={row.cost}
                        onChange={(event) => updateRow(row.key, { cost: event.target.value })}
                        inputMode="decimal"
                        className="h-9 text-right tabular-nums"
                        aria-label={`Unit cost for ${row.label}`}
                      />
                    </label>
                  ) : null}
                </div>
                {row.id || customSkus.has(row.key) ? null : (
                  <p className="text-xs text-muted-foreground">SKU follows the base SKU</p>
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
                    <th className="px-3 py-2">Unit cost</th>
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
                            <PreviewableImage src={inheritedImageFor(row)} alt={`${row.label || DEFAULT_VARIANT_LABEL} inherited image`} className="size-9 rounded opacity-40" />
                            <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs font-medium uppercase tracking-wide text-foreground/70">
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
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          follows the base SKU
                        </p>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <Input
                        value={row.barcode ?? ''}
                        onChange={(event) => updateRow(row.key, { barcode: event.target.value.replace(/\D/g, '').slice(0, 13) })}
                        inputMode="numeric"
                        placeholder={row.hasBarcode ? row.barcode ?? '' : 'Auto on save'}
                        className="h-8 w-[130px] font-mono text-xs tabular-nums"
                        aria-label={`Barcode for ${row.label}`}
                      />
                      {row.barcode && manualBarcodeFieldError(row.barcode) ? (
                        <p className="mt-0.5 text-xs font-medium text-destructive" role="alert">{manualBarcodeFieldError(row.barcode)}</p>
                      ) : null}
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
                        placeholder={pricePlaceholder}
                        aria-label={`Selling price for ${row.label}`}
                      />
                    </td>
                    {showCosts ? (
                      <td className="px-3 py-2">
                        <Input
                          value={row.cost}
                          onChange={(event) =>
                            updateRow(row.key, {
                              cost: event.target.value,
                            })
                          }
                          inputMode="decimal"
                          className="h-8 w-24 text-right tabular-nums"
                          aria-label={`Unit cost for ${row.label}`}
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
                        disabled={row.protected}
                        aria-label={row.protected ? `Cannot delete variant ${row.label}` : row.hasBarcode ? `Hide variant ${row.label}` : `Delete variant ${row.label}`}
                        title={
                          row.protected
                            ? protectedVariantMessage(row)
                            : row.hasBarcode
                              ? 'Hide on save — this variant has an assigned barcode, so it is kept and hidden rather than deleted'
                              : 'Delete this variant'
                        }
                        className="disabled:opacity-40"
                      >
                        {row.hasBarcode && !row.protected ? <EyeOff className="size-3.5" /> : <Trash2 className="size-3.5" />}
                      </Button>
                      {row.protected ? (
                        <span className="sr-only">{protectedVariantMessage(row)}</span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            {activeCount} of {rows.length} variants active. Deleting a row only
            removes it from this save: a saved variant with order, purchase,
            transfer or stock history can never be deleted — its remove action is
            disabled and it can only be deactivated — and a variant carrying an
            assigned barcode is hidden instead of deleted, keeping its code.
          </p>
        </div>
      ) : null}

      {hidden.length > 0 ? (
        <Collapsible className="rounded-lg border">
          <CollapsibleTrigger className="flex w-full items-center justify-between px-3 py-2 text-left">
            <span className="text-sm font-medium">
              Hidden combinations ({hidden.length})
            </span>
            <span className="text-xs text-muted-foreground">
              Deselected variants that keep their barcodes — not regenerated, restorable
            </span>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="space-y-1.5 border-t px-3 py-2">
              {hidden.map((row) => (
                <li key={row.key} className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/20 px-2 py-1.5">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{row.label || DEFAULT_VARIANT_LABEL}</p>
                    <p className="font-mono text-xs tabular-nums text-muted-foreground">
                      {row.sku}
                      {row.barcode ? ` · ${row.barcode}` : ''}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => restoreHidden(row.key)}
                    aria-label={`Restore variant ${row.label}`}
                  >
                    <ArchiveRestore className="size-3.5" /> Restore
                  </Button>
                </li>
              ))}
            </ul>
            <p className="px-3 pb-2 text-xs text-muted-foreground">
              Hidden variants stay in the database with their original id, barcode and stock item.
              Restoring brings the same variant back — it never creates a new identity or barcode.
            </p>
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </div>
  );
}
