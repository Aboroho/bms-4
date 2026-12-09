'use client';

import * as React from 'react';
import { PackageSearch, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { EmptyState } from '@/components/ui/empty-state';
import { ItemPicker } from '@/features/purchases/components/item-picker';
import { formatMoney, lineAmount, dec, discountAmount, money } from '@/lib/money';

export type OrderDraftLine = {
  key: string;
  stockItemId: string;
  sku: string;
  title: string;
  variantLabel: string | null;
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

export function OrderLineEditor({
  storeId,
  lines,
  onChange,
  allowStockWarning = true,
}: {
  storeId: string | null;
  lines: OrderDraftLine[];
  onChange: (lines: OrderDraftLine[]) => void;
  allowStockWarning?: boolean;
}) {
  const update = (key: string, patch: Partial<OrderDraftLine>) => {
    onChange(lines.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  };

  const add = (item: { id: string; sku: string; title: string; variantLabel: string | null; price: string; listPrice: string; available: number }) => {
    onChange([
      ...lines,
      {
        key: `${item.id}-${Date.now()}`,
        stockItemId: item.id,
        sku: item.sku,
        title: item.title,
        variantLabel: item.variantLabel,
        available: item.available,
        listPrice: item.listPrice,
        quantity: '1',
        unitPrice: item.price,
        discountType: 'FIXED',
        discountValue: '',
      },
    ]);
  };

  return (
    <div className="space-y-3">
      <ItemPicker storeId={storeId} onPick={add} excludeIds={lines.map((line) => line.stockItemId)} placeholder="Search products to add to the order…" />
      {lines.length === 0 ? (
        <EmptyState icon={PackageSearch} title="No items yet" description="Search above to add products. Stock availability comes from the order's store." />
      ) : (
        <div className="space-y-2">
          {lines.map((line) => {
            const total = lineTotalOf(line);
            const overStock = allowStockWarning && Number(line.quantity) > line.available;
            return (
              <div key={line.key} className="rounded-lg border p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">
                      {line.title}
                      {line.variantLabel ? <span className="text-muted-foreground"> · {line.variantLabel}</span> : null}
                    </p>
                    <p className="font-mono text-xs text-muted-foreground">{line.sku}</p>
                    <p className="mt-0.5 flex items-center gap-1.5 text-xs">
                      <Badge variant={line.available > 0 ? 'secondary' : 'destructive'}>
                        {line.available > 0 ? `${line.available} available` : 'out of stock'}
                      </Badge>
                      <span className="text-muted-foreground">List {formatMoney(line.listPrice)}</span>
                      {overStock ? <Badge variant="warning">exceeds available</Badge> : null}
                    </p>
                  </div>
                  <Button type="button" variant="ghost" size="icon-sm" onClick={() => onChange(lines.filter((candidate) => candidate.key !== line.key))} aria-label="Remove item">
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
                <div className="mt-2 grid gap-2 sm:grid-cols-[80px_120px_110px_100px_1fr]">
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-muted-foreground" htmlFor={`qty-${line.key}`}>
                      Qty
                    </label>
                    <Input
                      id={`qty-${line.key}`}
                      value={line.quantity}
                      onChange={(event) => update(line.key, { quantity: event.target.value })}
                      inputMode="numeric"
                      className="h-8 text-right tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-muted-foreground" htmlFor={`price-${line.key}`}>
                      Unit price
                    </label>
                    <Input
                      id={`price-${line.key}`}
                      value={line.unitPrice}
                      onChange={(event) => update(line.key, { unitPrice: event.target.value })}
                      inputMode="decimal"
                      className="h-8 text-right tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-muted-foreground" htmlFor={`dtype-${line.key}`}>
                      Discount
                    </label>
                    <Select value={line.discountType} onValueChange={(value) => update(line.key, { discountType: value as 'FIXED' | 'PERCENT' })}>
                      <SelectTrigger id={`dtype-${line.key}`} className="h-8">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="FIXED">৳ off</SelectItem>
                        <SelectItem value="PERCENT">% off</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-muted-foreground" htmlFor={`dval-${line.key}`}>
                      Amount
                    </label>
                    <Input
                      id={`dval-${line.key}`}
                      value={line.discountValue}
                      onChange={(event) => update(line.key, { discountValue: event.target.value })}
                      inputMode="decimal"
                      placeholder="0"
                      className="h-8 text-right tabular-nums"
                    />
                  </div>
                  <div className="flex items-end justify-end">
                    <p className="text-sm font-semibold tabular-nums">{formatMoney(total)}</p>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
