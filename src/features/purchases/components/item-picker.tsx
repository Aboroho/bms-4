'use client';

import * as React from 'react';
import { Search, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { searchVariantsAction, type PickerVariant } from '@/features/catalogue/picker-actions';
import { formatMoney } from '@/lib/money';

/** A picked variant: `id` is the variant id, which is what documents store. */
export type PickedStockItem = {
  id: string;
  productId: string;
  sku: string;
  title: string;
  variantLabel: string | null;
  imageUrl: string | null;
  price: string;
  listPrice: string;
  available: number;
};

function toPickedStockItem(variant: PickerVariant): PickedStockItem {
  return {
    id: variant.id,
    productId: variant.productId,
    sku: variant.sku,
    title: variant.productTitle,
    variantLabel: variant.variantLabel,
    imageUrl: variant.imageUrl,
    price: variant.price,
    listPrice: variant.price,
    available: variant.available,
  };
}

/**
 * Server-backed SKU picker. Results include the current store's availability so
 * staff can see what is sellable without leaving the form.
 */
export function ItemPicker({
  storeId,
  onPick,
  excludeIds = [],
  placeholder = 'Search by product name or SKU…',
  showAvailability = true,
}: {
  storeId: string | null;
  onPick: (item: PickedStockItem) => void;
  excludeIds?: string[];
  placeholder?: string;
  showAvailability?: boolean;
}) {
  const [query, setQuery] = React.useState('');
  const [open, setOpen] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [results, setResults] = React.useState<PickedStockItem[]>([]);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    // `cancelled` guards against a slow earlier search landing after a newer
    // one and showing results for a query the user has already moved on from.
    let cancelled = false;
    const handle = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const result = await searchVariantsAction({ query, storeId });
        if (cancelled) return;
        if (result.ok) {
          setResults(result.data.map(toPickedStockItem).filter((item) => !excludeIds.includes(item.id)));
        } else {
          setError(result.error);
          setResults([]);
        }
      } catch {
        if (!cancelled) {
          setError('Could not search right now. Check the connection and try again.');
          setResults([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [query, open, storeId, excludeIds]);

  return (
    <div className="relative">
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onFocus={() => setOpen(true)}
            placeholder={placeholder}
            className="pl-8"
            aria-label="Search items"
            role="combobox"
            aria-expanded={open}
            aria-controls="item-picker-results"
          />
        </div>
        {open ? (
          <Button type="button" variant="outline" size="icon" onClick={() => setOpen(false)} aria-label="Close search">
            <X className="size-4" />
          </Button>
        ) : null}
      </div>
      {open ? (
        <div id="item-picker-results" className="absolute z-30 mt-1 max-h-[320px] w-full overflow-y-auto rounded-lg border bg-popover p-1 shadow-lg">
          {loading ? (
            <div className="space-y-2 p-2">
              {Array.from({ length: 3 }).map((_, index) => (
                <Skeleton key={index} className="h-9 w-full" />
              ))}
            </div>
          ) : error ? (
            <p className="p-3 text-sm text-destructive">{error}</p>
          ) : results.length === 0 ? (
            <p className="p-3 text-sm text-muted-foreground">No matching items. Create the product first, then order it.</p>
          ) : (
            results.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onPick(item);
                  setOpen(false);
                  setQuery('');
                }}
                className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
              >
                <span className="min-w-0">
                  <span className="block break-words font-medium">
                    {item.title}
                    {item.variantLabel ? <span className="text-muted-foreground"> · {item.variantLabel}</span> : null}
                  </span>
                  <span className="block font-mono text-xs text-muted-foreground">{item.sku}</span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {showAvailability ? (
                    <Badge variant={item.available > 0 ? 'secondary' : 'destructive'}>{item.available > 0 ? `${item.available} available` : 'out of stock'}</Badge>
                  ) : null}
                  <span className="tabular-nums">{formatMoney(item.price)}</span>
                </span>
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
