'use client';

import * as React from 'react';
import { Search, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { searchStockItemsAction } from '@/features/catalogue/server/picker.actions';
import { formatMoney } from '@/lib/money';
import { can } from '@/lib/auth/authorize';

export type PickedStockItem = {
  id: string;
  sku: string;
  title: string;
  variantLabel: string | null;
  price: string;
  listPrice: string;
  available: number;
};

/**
 * Server-backed SKU picker. Results include the current store's availability so
 * staff can see what is sellable without leaving the form.
 */
export function ItemPicker({
  storeId,
  onPick,
  excludeIds,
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

  /*
   * Identity stability. `excludeIds = []` used to mint a fresh array on every
   * render, which re-ran the search effect on every keystroke in the parent
   * form — results, loading skeleton and dropdown all unmounted and remounted,
   * so the whole adjustment line flickered while typing. The exclude list is
   * kept in a ref and compared by content; a new search only starts when the
   * query, the open state, the store or the *contents* of the exclusion list
   * actually change. The fetched list is always filtered by the latest ref, so
   * an item becomes excluded immediately without triggering a refetch.
   */
  const excludeRef = React.useRef<string[]>(excludeIds ?? []);
  excludeRef.current = excludeIds ?? [];

  const storeRef = React.useRef(storeId);
  React.useEffect(() => {
    if (storeRef.current !== storeId) {
      // Rows from another store would be wrong; clear rather than dim them.
      storeRef.current = storeId;
      setResults([]);
    }
    if (!open) return;
    // `cancelled` guards against a slow earlier search landing after a newer
    // one and showing results for a query the user has already moved on from.
    let cancelled = false;
    const handle = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const result = await searchStockItemsAction({ query, storeId });
        if (cancelled) return;
        if (result.ok) {
          const latest = excludeRef.current;
          setResults(result.data.filter((item) => !latest.includes(item.id)));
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
  }, [query, open, storeId]);

  const visibleResults = results.filter((item) => !excludeRef.current.includes(item.id));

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
        <div id="item-picker-results" className="absolute z-30 mt-2 max-h-[min(24rem,60dvh)] w-full overflow-y-auto rounded-2xl border border-border/80 bg-popover p-1.5 shadow-xl shadow-foreground/10">
          {/*
            The previously fetched rows stay on screen while the next search is
            in flight (dimmed, not replaced by a skeleton): swapping the list
            for placeholders on every keystroke is what made the dropdown
            visibly jump. The skeleton only appears before the first result.
          */}
          {loading ? (
            <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-0.5 overflow-hidden rounded-t-lg bg-primary/20">
              <div className="h-full w-1/3 animate-pulse bg-primary" />
            </div>
          ) : null}
          {error ? (
            <p className="p-3 text-sm text-destructive">{error}</p>
          ) : visibleResults.length === 0 ? (
            loading ? (
              <div className="space-y-2 p-2">
                {Array.from({ length: 3 }).map((_, index) => (
                  <Skeleton key={index} className="h-9 w-full" />
                ))}
              </div>
            ) : (
              <p className="p-3 text-sm text-muted-foreground">No matching items. Create the product first, then order it.</p>
            )
          ) : (
            <div className={loading ? 'opacity-60 transition-opacity' : 'transition-opacity'}>
            {visibleResults.map((item) => (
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
            ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
