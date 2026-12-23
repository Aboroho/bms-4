'use client';

import * as React from 'react';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { stockStoreBreakdownAction } from '@/features/stock/server/stock.actions';
import { availableClass } from '@/features/inventory/ui/components/inventory-indicators';
import { STOCK_PAGE_BREAKDOWN_FIGURES, type StockStoreBreakdown } from '@/features/stock/shared';
import { cn } from '@/lib/utils';
import { Boxes } from 'lucide-react';

export type BreakdownTarget = {
  /** Exactly one of these is set: a variant, or a whole base product. */
  stockItemId?: string;
  productId?: string;
  title: string;
};

const SCOPE_LABEL: Record<'ORDER' | 'STOCK_VIEW' | 'BOTH', string> = {
  ORDER: 'Order creation',
  STOCK_VIEW: 'Stock visibility',
  BOTH: 'Both',
};

const SCOPE_VARIANT: Record<'ORDER' | 'STOCK_VIEW' | 'BOTH', 'outline' | 'info' | 'success'> = {
  ORDER: 'outline',
  STOCK_VIEW: 'info',
  BOTH: 'success',
};

/** The four Stock-page buckets per store, in the same order as the product rows. */
const STORE_FIGURES = STOCK_PAGE_BREAKDOWN_FIGURES;

/**
 * Read-only store-wise breakdown. A dialog on desktop and a bottom sheet on a
 * phone, both supplied by the shared ResponsiveDialog. Stores appear once even
 * when they belong to both assignments, keep their scope label (Order creation,
 * Stock visibility or Both), and show exactly the four Stock-page buckets —
 * Available, Booked, In air and Incoming transit — each reported against the
 * store that owns it.
 */
export function StoreBreakdownDialog({
  target,
  onOpenChange,
}: {
  target: BreakdownTarget | null;
  onOpenChange: (target: BreakdownTarget | null) => void;
}) {
  const [data, setData] = React.useState<StockStoreBreakdown | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);

  React.useEffect(() => {
    if (!target) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setData(null);
    void stockStoreBreakdownAction({ stockItemId: target.stockItemId, productId: target.productId }).then((result) => {
      if (cancelled) return;
      setLoading(false);
      if (result.ok) setData(result.data);
      else setError(result.error);
    });
    return () => {
      cancelled = true;
    };
  }, [target]);

  return (
    <ResponsiveDialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onOpenChange(null);
      }}
      title="Stock by store"
      description={target ? `${target.title} — only stores you are assigned to appear here.` : undefined}
      mobileDefaultHeight={0.72}
      maxWidth="max-w-2xl"
      footer={null}
    >
      {loading ? (
        <p className="py-6 text-center text-sm text-muted-foreground">Loading store quantities…</p>
      ) : error ? (
        <p className="py-6 text-center text-sm text-destructive">{error}</p>
      ) : !data || data.rows.length === 0 ? (
        <EmptyState
          icon={Boxes}
          title="No stores in your scope"
          description="Ask an administrator for order-creation or stock-visibility store access."
        />
      ) : (
        <ul className="space-y-3">
          {data.rows.map((row) => (
            <li key={row.storeId} className="rounded-lg border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-words text-sm font-medium">{row.storeName}</span>
                <Badge variant={SCOPE_VARIANT[row.scope]} className="text-[10px]">
                  {SCOPE_LABEL[row.scope]}
                </Badge>
              </div>
              <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 sm:grid-cols-3 lg:grid-cols-5">
                {STORE_FIGURES.map((figure) => (
                  <div key={figure.key} className="min-w-0">
                    <dt className="truncate text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{figure.label}</dt>
                    <dd className={cn('text-sm font-medium tabular-nums', figure.key === 'available' ? availableClass(row.available) : undefined)}>
                      {figure.value(row)}
                    </dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      )}
    </ResponsiveDialog>
  );
}
