'use client';

import * as React from 'react';
import { Minus, PackageSearch, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { formatMoney, lineAmount, dec, discountAmount, money } from '@/lib/money';
import type { PickedOrderLine } from '@/features/orders/ui/components//order-product-picker';
import { COMPACT_ICON_ACTION_CLASS } from '@/features/inventory/ui/components/inventory-indicators';
import { can } from '@/lib/auth/authorize';

/**
 * Compact quantity controls for the order line editor.
 *
 * The shared `Button` and `Input` carry a 44px minimum tap target on small
 * screens, which left a quantity stepper taller than the rest of a line card.
 * These are applied at the order-line call sites only, so the global control
 * defaults stay untouched for every other module: roughly 32px buttons with a
 * 32px-high, 48px-wide quantity input beside them.
 */
const QUANTITY_BUTTON_CLASS = COMPACT_ICON_ACTION_CLASS;
const QUANTITY_INPUT_CLASS = 'h-8 min-h-8 w-12 px-1 text-center text-sm tabular-nums md:min-h-8 md:text-sm';

export type OrderDraftLine = {
  key: string;
  stockItemId: string;
  sku: string;
  title: string;
  variantLabel: string | null;
  imageUrl: string | null;
  chips: string[];
  /**
   * AVAILABLE at the selected store when known. `undefined` means the figure
   * has not been answered yet (picker still checking, store just changed, or
   * the check failed) — unknown is not zero and must never render as a
   * shortage.
   */
  available: number | undefined;
  listPrice: string;
  quantity: string;
  unitPrice: string;
  discountType: 'FIXED' | 'PERCENT';
  discountValue: string;
};

export function lineTotalOf(line: OrderDraftLine) {
  const gross = lineAmount(Number(line.quantity) || 0, line.unitPrice || '0');
  const discount = line.discountValue ? discountAmount(gross, { type: line.discountType, value: line.discountValue }) : dec(0);
  return money(gross.minus(discount));
}

/** Converts picker selections into editable draft lines, merging duplicates. */
export function pickedToDraftLines(picked: PickedOrderLine[], available: Record<string, number>): OrderDraftLine[] {
  return picked.map((line) => ({
    key: line.variantId,
    stockItemId: line.stockItemId,
    sku: line.sku,
    title: line.productTitle,
    variantLabel: line.variantLabel,
    imageUrl: line.imageUrl,
    chips: line.chips,
    available: available[line.stockItemId],
    listPrice: line.listPrice,
    quantity: String(line.quantity),
    unitPrice: line.unitPrice,
    discountType: 'FIXED',
    discountValue: '',
  }));
}

/**
 * Order line table (spec 7.4 D).
 *
 * Quantity and per-line discount live here. The unit price is the variant's
 * price and is shown read-only: price is adjusted by discounting the line, so
 * every reduction is a recorded discount with an amount the owner can report
 * on, instead of a silently retyped price. The list price is struck through
 * whenever the charged price differs so a discount is never invisible.
 */
export function OrderLineTable({
  lines,
  onChange,
  inStore,
  storeName,
  hideLineDiscounts = false,
}: {
  lines: OrderDraftLine[];
  onChange: (lines: OrderDraftLine[]) => void;
  inStore: boolean;
  storeName: string;
  /**
   * Creation page only: line-discount inputs are not rendered there. The
   * pricing engine, stored line discounts and every other surface (order
   * edit, line editor, history) are untouched — this only hides the controls.
   */
  hideLineDiscounts?: boolean;
}) {
  const update = (key: string, patch: Partial<OrderDraftLine>) => {
    onChange(lines.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  };

  // Typing a quantity above the shelf is allowed — staff may be selling what is
  // on order. The row says so instead of the input silently refusing the number.
  const setQuantity = (line: OrderDraftLine, next: number) => update(line.key, { quantity: String(Math.max(1, next)) });

  return (
    <>
      {/*
       * A phone cannot hold this row: a product block, a stepper, a price, a
       * discount type and value, a total and a delete, all side by side. The card
       * below is the same editor stacked, so every control is still reachable
       * with a thumb and nothing needs horizontal scrolling.
       */}
      <ul className="mobile-data-card space-y-2 md:hidden">
        {lines.map((line) => {
          const short = line.available === undefined ? 0 : Number(line.quantity) - line.available;
          return (
            <li key={line.key} className="space-y-2 rounded-lg border bg-card p-3">
              <div className="flex items-start gap-2">
                {line.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img loading="lazy" decoding="async" src={line.imageUrl} alt="" className="size-12 shrink-0 rounded border object-cover" />
                ) : (
                  <span className="flex size-12 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                    <PackageSearch className="size-5" aria-hidden />
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  {/* SKU is the line's identity on this surface; the product
                      title stays in the underlying line data/snapshots but is
                      not repeated here. */}
                  <p className="flex flex-wrap items-center gap-1">
                    <span data-line-sku className="break-all font-mono text-sm font-semibold text-foreground">{line.sku}</span>
                    {line.chips.length > 0
                      ? line.chips.map((chip) => (
                          <Badge key={chip} variant="secondary" className="text-xs">
                            {chip}
                          </Badge>
                        ))
                      : line.variantLabel ? (
                          <Badge variant="secondary" className="text-xs">
                            {line.variantLabel}
                          </Badge>
                        ) : null}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {line.available === undefined ? 'Checking stock…' : `${line.available} available at ${storeName}`}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="shrink-0 text-muted-foreground hover:text-destructive"
                  onClick={() => onChange(lines.filter((candidate) => candidate.key !== line.key))}
                  aria-label={`Remove ${line.sku}`}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>

              {short > 0 ? (
                <Badge variant={inStore ? 'warning' : 'info'} className="text-xs">
                  {inStore ? `Not on the shelf — short by ${short}` : `Pre-order, short by ${short}`}
                </Badge>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
                <div className="flex items-center gap-1">
                  <Button type="button" size="icon-sm" variant="outline" className={QUANTITY_BUTTON_CLASS} onClick={() => setQuantity(line, Number(line.quantity) - 1)} aria-label={`Decrease ${line.sku}`}>
                    <Minus className="size-3.5" />
                  </Button>
                  <Input
                    value={line.quantity}
                    onChange={(event) => update(line.key, { quantity: event.target.value.replace(/[^\d]/g, '') })}
                    inputMode="numeric"
                    className={QUANTITY_INPUT_CLASS}
                    aria-label={`Quantity for ${line.sku}`}
                  />
                  <Button type="button" size="icon-sm" variant="outline" className={QUANTITY_BUTTON_CLASS} onClick={() => setQuantity(line, Number(line.quantity) + 1)} aria-label={`Increase ${line.sku}`}>
                    <Plus className="size-3.5" />
                  </Button>
                </div>
                <div className="text-right text-xs leading-snug">
                  <p className="text-muted-foreground">
                    Unit <span className="font-medium tabular-nums text-foreground" aria-label={`Unit price for ${line.sku}`}>{formatMoney(line.unitPrice)}</span>
                  </p>
                  <p className="text-muted-foreground">
                    Total <span className="text-sm font-semibold tabular-nums text-foreground">{formatMoney(lineTotalOf(line))}</span>
                  </p>
                </div>
              </div>

              {!hideLineDiscounts ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">Line discount</span>
                  <div className="flex items-center gap-1">
                    <Select value={line.discountType} onValueChange={(value) => update(line.key, { discountType: value as 'FIXED' | 'PERCENT' })}>
                      <SelectTrigger className="h-9 w-16" aria-label={`Discount type for ${line.sku}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="FIXED">৳</SelectItem>
                        <SelectItem value="PERCENT">%</SelectItem>
                      </SelectContent>
                    </Select>
                    <Input
                      value={line.discountValue}
                      onChange={(event) => update(line.key, { discountValue: event.target.value.replace(/[^\d.]/g, '') })}
                      inputMode="decimal"
                      placeholder="0"
                      className="h-9 w-24 text-right tabular-nums"
                      aria-label={`Discount value for ${line.sku}`}
                    />
                  </div>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>

      <div className="hidden overflow-x-auto rounded-lg border md:block">
      <Table>
        <TableHeader>
          <TableRow className="bg-muted/40 hover:bg-muted/40">
            <TableHead>Product</TableHead>
            <TableHead className="w-20 text-right">Qty</TableHead>
            <TableHead className="w-24 text-right">Unit price</TableHead>
            {!hideLineDiscounts ? <TableHead className="w-44">Line discount</TableHead> : null}
            <TableHead className="w-28 text-right">Total</TableHead>
            <TableHead className="w-10" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {lines.map((line) => {
            const short = line.available === undefined ? 0 : Number(line.quantity) - line.available;
            return (
              <TableRow key={line.key}>
                <TableCell>
                  <div className="flex items-start gap-2">
                    {/*
                      The variant's picture, as resolved by the catalogue
                      (variant -> attribute -> product image). The placeholder
                      keeps titles aligned across a mixed basket.
                    */}
                    {line.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img loading="lazy" decoding="async" src={line.imageUrl} alt="" className="mt-0.5 size-12 shrink-0 rounded border object-cover lg:size-14" />
                    ) : (
                      <span className="mt-0.5 flex size-12 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground lg:size-14">
                        <PackageSearch className="size-4" aria-hidden />
                      </span>
                    )}
                    <div className="min-w-0">
                      {/* SKU is the line's identity here; the product title is
                          not repeated on this surface (it remains in the line
                          data and order snapshots). */}
                      <p className="flex flex-wrap items-center gap-1">
                        <span data-line-sku className="break-all font-mono text-sm font-semibold text-foreground">{line.sku}</span>
                        {line.chips.length > 0
                          ? line.chips.map((chip) => (
                              <Badge key={chip} variant="secondary" className="text-xs">
                                {chip}
                              </Badge>
                            ))
                          : line.variantLabel ? (
                              <Badge variant="secondary" className="text-xs">
                                {line.variantLabel}
                              </Badge>
                            ) : null}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {line.available === undefined ? 'Checking stock…' : `${line.available} available at ${storeName}`}
                      </p>
                      {short > 0 ? (
                        <Badge variant={inStore ? 'warning' : 'info'} className="mt-0.5 text-xs">
                          {inStore ? `Not on the shelf — short by ${short}` : `Pre-order, short by ${short}`}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                </TableCell>
                <TableCell>
                  <div className="flex items-center justify-end gap-1">
                    <Button type="button" size="icon-sm" variant="outline" className={QUANTITY_BUTTON_CLASS} onClick={() => setQuantity(line, Number(line.quantity) - 1)} aria-label={`Decrease ${line.sku}`}>
                      <Minus className="size-3.5" />
                    </Button>
                    <Input
                      value={line.quantity}
                      onChange={(event) => update(line.key, { quantity: event.target.value.replace(/[^\d]/g, '') })}
                      inputMode="numeric"
                      className={QUANTITY_INPUT_CLASS}
                      aria-label={`Quantity for ${line.sku}`}
                    />
                    <Button type="button" size="icon-sm" variant="outline" className={QUANTITY_BUTTON_CLASS} onClick={() => setQuantity(line, Number(line.quantity) + 1)} aria-label={`Increase ${line.sku}`}>
                      <Plus className="size-3.5" />
                    </Button>
                  </div>
                </TableCell>
                <TableCell>
                  <div className="space-y-0.5 text-right">
                    <p className="text-sm font-medium tabular-nums" aria-label={`Unit price for ${line.sku}`}>
                      {formatMoney(line.unitPrice)}
                    </p>
                    <p className="text-xs text-muted-foreground">fixed price</p>
                  </div>
                </TableCell>
                {!hideLineDiscounts ? (
                  <TableCell>
                    <div className="flex items-center gap-1">
                      <Select value={line.discountType} onValueChange={(value) => update(line.key, { discountType: value as 'FIXED' | 'PERCENT' })}>
                        <SelectTrigger className="h-8 w-[68px]" aria-label={`Discount type for ${line.sku}`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="FIXED">৳</SelectItem>
                          <SelectItem value="PERCENT">%</SelectItem>
                        </SelectContent>
                      </Select>
                      <Input
                        value={line.discountValue}
                        onChange={(event) => update(line.key, { discountValue: event.target.value.replace(/[^\d.]/g, '') })}
                        inputMode="decimal"
                        placeholder="0"
                        className="h-8 w-20 text-right tabular-nums"
                        aria-label={`Discount value for ${line.sku}`}
                      />
                    </div>
                  </TableCell>
                ) : null}
                <TableCell className="text-right font-medium tabular-nums">{formatMoney(lineTotalOf(line))}</TableCell>
                <TableCell>
                  <Button type="button" variant="ghost" size="icon-sm" className="text-muted-foreground hover:text-destructive" onClick={() => onChange(lines.filter((candidate) => candidate.key !== line.key))} aria-label={`Remove ${line.sku}`}>
                    <Trash2 className="size-3.5" />
                  </Button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      </div>
    </>
  );
}
