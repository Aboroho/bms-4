'use client';

import * as React from 'react';
import { Boxes } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { stockStoreBreakdownAction } from '@/features/stock/server/stock.actions';
import { availableClass } from '@/features/inventory/ui/components/inventory-indicators';
import {
  STOCK_PAGE_BREAKDOWN_FIGURES,
  type StockStoreBreakdown,
} from '@/features/stock/shared';
import { cn } from '@/lib/utils';

const SCOPE_LABEL: Record<'ORDER' | 'STOCK_VIEW' | 'BOTH', string> = {
  ORDER: 'Order creation',
  STOCK_VIEW: 'Stock visibility',
  BOTH: 'Both',
};

/**
 * Inline store quantities for one stock item, shown beneath a variant row when
 * its expand control is open. Read-only, fetched once per mount through the
 * existing breakdown action, and showing exactly the four Stock-page buckets —
 * the same figures the Stores dialog reports.
 */
export function VariantStorePanel({ stockItemId }: { stockItemId: string }) {
  const [data, setData] = React.useState<StockStoreBreakdown | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);

  React.useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void stockStoreBreakdownAction({ stockItemId }).then((result) => {
      if (cancelled) return;
      setLoading(false);
      if (result.ok) setData(result.data);
      else setError(result.error);
    });
    return () => {
      cancelled = true;
    };
  }, [stockItemId]);

  if (loading) return <p className="py-2 text-xs text-muted-foreground">Loading store quantities…</p>;
  if (error) return <p className="py-2 text-xs text-destructive">{error}</p>;
  if (!data || data.rows.length === 0) {
    return (
      <p className="flex items-center gap-1.5 py-2 text-xs text-muted-foreground">
        <Boxes className="size-3.5" aria-hidden /> No stores in your scope hold this item.
      </p>
    );
  }
  return (
    <ul className="space-y-2">
      {data.rows.map((row) => (
        <li key={row.storeId} className="rounded-md border bg-card p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 break-words text-xs font-medium">{row.storeName}</span>
            <Badge variant="outline" className="text-[10px]">
              {SCOPE_LABEL[row.scope]}
            </Badge>
          </div>
          <dl className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-1 sm:grid-cols-4">
            {STOCK_PAGE_BREAKDOWN_FIGURES.map((figure) => (
              <div key={figure.key} className="min-w-0">
                <dt className="truncate text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{figure.label}</dt>
                <dd className={cn('text-sm font-medium tabular-nums', figure.key === 'available' ? availableClass(row.available) : undefined)}>
                  {figure.value(row)}
                </dd>
              </div>
            ))}
          </dl>
        </li>
      ))}
    </ul>
  );
}
