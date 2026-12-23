'use client';

import * as React from 'react';
import { Package } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { formatMoney } from '@/lib/money';
import { CostEditor } from './cost-editor';
import { BulkVariantDialog, VariantPricingDialog } from './quick-edit-dialogs';

export type VariantRow = {
  id: string;
  stockItemId: string | null;
  label: string;
  sku: string;
  barcode: string | null;
  listPrice: string;
  sellingPrice: string;
  discountPrice: string | null;
  discountDisabled: boolean;
  effectiveSelling: string;
  effectiveDiscount: string | null;
  cost: string | null;
  stock: number;
  imageUrl: string | null;
  isActive: boolean;
};

/**
 * Variants and their prices.
 *
 * The table shows the *effective* price (what a customer pays) next to the
 * stored override, so "inherited" and "manually set" are visually distinct. Bulk
 * selection only exists from `md` up: on a phone the rows are a card list and the
 * per-row dialog is the only editor, which removes any ambiguity about which
 * variants a bulk action would hit.
 */
export function VariantTable({
  productId,
  variants,
  showCosts,
  canEdit,
  canEditCosts,
  focusStockItemId,
}: {
  productId: string;
  variants: VariantRow[];
  showCosts: boolean;
  canEdit: boolean;
  canEditCosts: boolean;
  /** Variant context preserved from elsewhere (e.g. a stock variant row). */
  focusStockItemId?: string | null;
}) {
  const [selected, setSelected] = React.useState<string[]>([]);
  const selectable = variants.filter((variant) => variant.isActive).map((variant) => variant.id);
  const allSelected = selectable.length > 0 && selectable.every((id) => selected.includes(id));
  const focusVariantId = variants.find((variant) => variant.stockItemId === focusStockItemId)?.id ?? null;

  React.useEffect(() => {
    if (!focusVariantId) return;
    const row = document.getElementById(`variant-row-${focusVariantId}`);
    const card = document.getElementById(`variant-card-${focusVariantId}`);
    const target = row && row.getClientRects().length > 0 ? row : card ?? row;
    target?.scrollIntoView({ block: 'center' });
  }, [focusVariantId]);

  const toggle = (id: string, checked: boolean) =>
    setSelected((current) => (checked ? [...new Set([...current, id])] : current.filter((entry) => entry !== id)));

  return (
    <div className="space-y-3">
      {canEdit ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="hidden items-center gap-2 md:flex">
            <Checkbox
              checked={allSelected}
              onCheckedChange={(checked) => setSelected(checked === true ? selectable : [])}
              aria-label="Select all variants"
            />
            <span className="text-xs text-muted-foreground">
              {selected.length > 0 ? `${selected.length} selected` : 'Select variants for a bulk change'}
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            <BulkVariantDialog productId={productId} variants={variants.map(toDialogVariant)} selectedIds={selected} />
          </div>
        </div>
      ) : null}

      <div className="hidden overflow-x-auto rounded-xl border bg-card md:block">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <TableHead className="w-8" />
              <TableHead>Variant</TableHead>
              <TableHead className="whitespace-nowrap">SKU / barcode</TableHead>
              <TableHead className="whitespace-nowrap text-right">Sells at</TableHead>
              {showCosts ? <TableHead className="whitespace-nowrap text-right">Cost</TableHead> : null}
              <TableHead className="whitespace-nowrap text-right">Stock</TableHead>
              {canEdit ? <TableHead className="text-right">Actions</TableHead> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {variants.map((variant) => (
              <TableRow
                key={variant.id}
                id={`variant-row-${variant.id}`}
                className={focusVariantId === variant.id ? 'bg-primary/5 outline outline-1 outline-primary/30' : undefined}
              >
                <TableCell>
                  <Checkbox
                    checked={selected.includes(variant.id)}
                    disabled={!variant.isActive}
                    onCheckedChange={(checked) => toggle(variant.id, checked === true)}
                    aria-label={`Select ${variant.label}`}
                  />
                </TableCell>
                <TableCell>
                  <div className="flex items-center gap-2">
                    {variant.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={variant.imageUrl} alt="" className="size-8 shrink-0 rounded border object-cover" />
                    ) : (
                      <span className="flex size-8 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                        <Package className="size-3.5" aria-hidden />
                      </span>
                    )}
                    <div className="min-w-0">
                      <p className="whitespace-nowrap font-medium">{variant.label}</p>
                      {/* Where the price comes from stays visible, just not in a
                          column of its own: the table has to fit the card. */}
                      <p className="whitespace-nowrap text-xs text-muted-foreground">{sourceLabel(variant)}</p>
                    </div>
                    {!variant.isActive ? <Badge variant="muted">Inactive</Badge> : null}
                  </div>
                </TableCell>
                {/*
                  * A SKU is an identifier, not prose: wrapping it over four lines
                  * made the column unreadable, while its own column plus a barcode
                  * column pushed cost and actions off the card. Both live here now,
                  * and the list price is the struck-through figure under "Sells at".
                  */}
                <TableCell className="whitespace-nowrap font-mono text-xs">
                  <div>{variant.sku}</div>
                  <div className="text-muted-foreground tabular-nums">{variant.barcode ?? 'No barcode'}</div>
                </TableCell>
                <TableCell className="whitespace-nowrap text-right tabular-nums">
                  <span className="font-medium">{formatMoney(variant.effectiveDiscount ?? variant.effectiveSelling)}</span>
                  {variant.effectiveDiscount ? (
                    <span className="ml-1 whitespace-nowrap text-xs text-muted-foreground line-through">{formatMoney(variant.effectiveSelling)}</span>
                  ) : null}
                </TableCell>
                {showCosts ? (
                  <TableCell className="whitespace-nowrap text-right">
                    <span className="inline-flex items-center gap-1 tabular-nums">
                      {formatMoney(variant.cost)}
                      {canEditCosts && variant.stockItemId ? (
                        <CostEditor
                          productId={productId}
                          stockItemId={variant.stockItemId}
                          label={variant.label}
                          currentCost={variant.cost}
                        />
                      ) : null}
                    </span>
                  </TableCell>
                ) : null}
                <TableCell className="whitespace-nowrap text-right tabular-nums">{variant.stock}</TableCell>
                {canEdit ? (
                  <TableCell className="text-right">
                    <VariantPricingDialog productId={productId} variant={toDialogVariant(variant)} />
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {/* Phone: one card per variant, with the same facts and the same actions. */}
      <div className="space-y-2 md:hidden">
        {variants.map((variant) => (
          <div
            key={variant.id}
            id={`variant-card-${variant.id}`}
            className={focusVariantId === variant.id ? 'rounded-lg border border-primary/40 bg-primary/5 p-3' : 'rounded-lg border bg-card p-3'}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                {variant.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={variant.imageUrl} alt="" className="size-9 shrink-0 rounded border object-cover" />
                ) : (
                  <span className="flex size-9 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                    <Package className="size-4" aria-hidden />
                  </span>
                )}
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{variant.label}</p>
                  <p className="truncate font-mono text-xs text-muted-foreground">{variant.sku}</p>
                </div>
              </div>
              <Badge variant={variant.isActive ? 'success' : 'muted'}>{variant.isActive ? 'Active' : 'Inactive'}</Badge>
            </div>
            <dl className="mt-2 grid grid-cols-2 gap-2 text-xs">
              <Figure label="Sells at" value={`${formatMoney(variant.effectiveDiscount ?? variant.effectiveSelling)}${variant.effectiveDiscount ? ' (sale)' : ''}`} />
              <Figure label="List" value={formatMoney(variant.listPrice)} />
              <Figure label="Price source" value={sourceLabel(variant)} />
              {showCosts ? <Figure label="Cost" value={formatMoney(variant.cost)} /> : null}
              <Figure label="Stock" value={String(variant.stock)} />
            </dl>
            {canEdit ? (
              <div className="mt-2 flex flex-wrap gap-1">
                <VariantPricingDialog productId={productId} variant={toDialogVariant(variant)} />
                {canEditCosts && variant.stockItemId ? (
                  <CostEditor productId={productId} stockItemId={variant.stockItemId} label={variant.label} currentCost={variant.cost} />
                ) : null}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}

function toDialogVariant(variant: VariantRow) {
  return {
    id: variant.id,
    label: variant.label,
    sku: variant.sku,
    sellingPrice: variant.sellingPrice,
    discountPrice: variant.discountPrice,
    discountDisabled: variant.discountDisabled,
    effectiveSelling: variant.effectiveSelling,
    effectiveDiscount: variant.effectiveDiscount,
  };
}

/** Where the price a customer pays actually came from. */
function sourceLabel(variant: VariantRow): string {
  if (variant.discountDisabled) return 'No discount';
  if (variant.sellingPrice && variant.discountPrice) return 'Own price + sale';
  if (variant.sellingPrice) return 'Own price';
  if (variant.discountPrice) return 'Own sale';
  return 'Inherited';
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="truncate font-medium tabular-nums">{value}</dd>
    </div>
  );
}
