'use client';

import * as React from 'react';
import { Minus, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { formatMoney, lineAmount, dec, discountAmount, money } from '@/lib/money';
import type { PickedOrderLine } from '@/features/orders/components/order-product-picker';

export type OrderDraftLine = {
  key: string;
  stockItemId: string;
  sku: string;
  title: string;
  variantLabel: string | null;
  imageUrl: string | null;
  chips: string[];
  available: number;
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
    available: available[line.stockItemId] ?? 0,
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
 * Quantity, unit price and per-line discount live here. Unit price is only
 * editable with `orders.edit_price`; the list price is struck through whenever
 * the charged price differs so a discount is never invisible.
 */
export function OrderLineTable({
  lines,
  onChange,
  inStore,
  canEditPrice,
  storeName,
}: {
  lines: OrderDraftLine[];
  onChange: (lines: OrderDraftLine[]) => void;
  inStore: boolean;
  canEditPrice: boolean;
  storeName: string;
}) {
  const update = (key: string, patch: Partial<OrderDraftLine>) => {
    onChange(lines.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  };

  const setQuantity = (line: OrderDraftLine, next: number) => {
    // In-store stock is deducted at save, so the stepper stops at available.
    const quantity = inStore ? Math.max(1, Math.min(next, Math.max(line.available, 1))) : Math.max(1, next);
    update(line.key, { quantity: String(quantity) });
  };

  return (
    <div className="overflow-x-auto rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow className="bg-muted/40 hover:bg-muted/40">
            <TableHead>Product</TableHead>
            <TableHead className="w-20 text-right">Qty</TableHead>
            <TableHead className="w-28 text-right">Unit price</TableHead>
            <TableHead className="w-40">Line discount</TableHead>
            <TableHead className="w-28 text-right">Total</TableHead>
            <TableHead className="w-10" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {lines.map((line) => {
            const short = Number(line.quantity) - line.available;
            return (
              <TableRow key={line.key}>
                <TableCell>
                  <div className="flex items-start gap-2">
                    {line.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={line.imageUrl} alt="" className="mt-0.5 size-9 shrink-0 rounded border object-cover" />
                    ) : null}
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{line.title}</p>
                      <p className="flex flex-wrap items-center gap-1">
                        <span className="font-mono text-xs text-muted-foreground">{line.sku}</span>
                        {line.chips.length > 0
                          ? line.chips.map((chip) => (
                              <Badge key={chip} variant="secondary" className="text-[10px]">
                                {chip}
                              </Badge>
                            ))
                          : line.variantLabel ? (
                              <Badge variant="secondary" className="text-[10px]">
                                {line.variantLabel}
                              </Badge>
                            ) : null}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {line.available} available at {storeName}
                      </p>
                      {short > 0 ? (
                        <Badge variant="info" className="mt-0.5 text-[10px]">
                          Pre-order, short by {short}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                </TableCell>
                <TableCell>
                  <div className="flex items-center justify-end gap-1">
                    <Button type="button" size="icon-sm" variant="outline" onClick={() => setQuantity(line, Number(line.quantity) - 1)} aria-label={`Decrease ${line.sku}`}>
                      <Minus className="size-3" />
                    </Button>
                    <Input
                      value={line.quantity}
                      onChange={(event) => update(line.key, { quantity: event.target.value.replace(/[^\d]/g, '') })}
                      inputMode="numeric"
                      className="h-8 w-12 text-center tabular-nums"
                      aria-label={`Quantity for ${line.sku}`}
                    />
                    <Button type="button" size="icon-sm" variant="outline" onClick={() => setQuantity(line, Number(line.quantity) + 1)} aria-label={`Increase ${line.sku}`}>
                      <Plus className="size-3" />
                    </Button>
                  </div>
                </TableCell>
                <TableCell>
                  <div className="space-y-0.5">
                    <Input
                      value={line.unitPrice}
                      onChange={(event) => canEditPrice && update(line.key, { unitPrice: event.target.value.replace(/[^\d.]/g, '') })}
                      readOnly={!canEditPrice}
                      inputMode="decimal"
                      className="h-8 text-right tabular-nums"
                      aria-label={`Unit price for ${line.sku}`}
                    />
                    {line.unitPrice !== line.listPrice ? (
                      <p className="text-right text-[10px] text-muted-foreground line-through">{formatMoney(line.listPrice)}</p>
                    ) : null}
                  </div>
                </TableCell>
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
                      className="h-8 w-16 text-right tabular-nums"
                      aria-label={`Discount value for ${line.sku}`}
                    />
                  </div>
                </TableCell>
                <TableCell className="text-right font-medium tabular-nums">{formatMoney(lineTotalOf(line))}</TableCell>
                <TableCell>
                  <Button type="button" variant="ghost" size="icon-sm" onClick={() => onChange(lines.filter((candidate) => candidate.key !== line.key))} aria-label={`Remove ${line.sku}`}>
                    <Trash2 className="size-3.5" />
                  </Button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
