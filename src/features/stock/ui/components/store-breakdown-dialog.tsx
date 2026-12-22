'use client';

import * as React from 'react';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { stockStoreBreakdownAction } from '@/features/stock/server/stock.actions';
import type { StockStoreBreakdown } from '@/features/stock/shared';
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

/**
 * Read-only store-wise breakdown. A dialog on desktop and a bottom sheet on a
 * phone, both supplied by the shared ResponsiveDialog. Stores appear once even
 * when they belong to both assignments, and In Air is reported business-wide
 * outside the per-store rows because it is not store-owned on this page.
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
        <div className="space-y-3">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[30rem] text-sm">
              <thead>
                <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">Store</th>
                  <th className="py-2 pr-3 text-right font-medium">Available</th>
                  <th className="py-2 pr-3 text-right font-medium">Booked</th>
                  <th className="py-2 pr-3 text-right font-medium">In Air</th>
                  <th className="py-2 text-right font-medium">Incoming transit</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row) => (
                  <tr key={row.storeId} className="border-b border-border/60 last:border-0">
                    <td className="py-2 pr-3">
                      <span className="block font-medium">{row.storeName}</span>
                      <Badge variant={SCOPE_VARIANT[row.scope]} className="mt-0.5 text-[10px]">
                        {SCOPE_LABEL[row.scope]}
                      </Badge>
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">{row.available}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{row.booked}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{row.inAir}</td>
                    <td className="py-2 text-right tabular-nums">{row.incomingTransit}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/*
            In Air is business-wide, so it is shown once here instead of being
            repeated against every store row.
          */}
          <p className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            In Air (business-wide): <span className="font-medium tabular-nums text-foreground">{data.inAirBusinessWide}</span>
            {' — '}the total across the whole business, not a per-store figure.
          </p>
        </div>
      )}
    </ResponsiveDialog>
  );
}
