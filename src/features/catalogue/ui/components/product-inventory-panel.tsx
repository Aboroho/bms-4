'use client';

import * as React from 'react';
import { Boxes } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { formatMoney } from '@/lib/money';
import { EmptyState } from '@/components/ui/empty-state';
import { StockItemRow } from '@/features/stock/ui/components/stock-item-row';
import { StoreBreakdownDialog, type BreakdownTarget } from '@/features/stock/ui/components/store-breakdown-dialog';
import { ScopedQuantityText, AvailableScopedQuantityText } from '@/features/stock/ui/components/stock-figure';
import { onHandFigure, type ProductStockVisibility, type ScopedQuantity, type StockBucketFigures } from '@/features/stock/shared';

/**
 * The Product Detail Inventory tab.
 *
 * Every stock item is rendered with `StockItemRow` — the exact component the
 * Stock page uses — and every figure comes from the Stock feature's own read
 * model (`getProductStockVisibility`), which folds balances through the same
 * `buildFigureIndex` and the same `resolveStoreScopes` as `getStockVisibilityPage`.
 * That is deliberate and load-bearing: for one stock item under one permission
 * scope, this tab and the Stock page report the same numbers, in the same
 * `order (visible)` notation, with the same Available emphasis and the same
 * store-breakdown interaction.
 *
 * Nothing here is hidden because of status: an inactive stock item, an
 * inactive product or an archived product still shows its stock, badged as
 * such, because the history is real. Stock ledger movements stay in the
 * Activity tab.
 */
export function ProductInventoryPanel({
  stock,
  focusedStockItemId,
  showCosts,
  costByStockItemId,
}: {
  /** Read on the server by the Stock feature's product read operation. */
  stock: ProductStockVisibility;
  /** The `?variant=<stockItemId>` deep link, highlighted in the list. */
  focusedStockItemId: string | null;
  /** Cost figures follow the existing `costs.view` permission. */
  showCosts: boolean;
  /** Current unit cost per stock item id, already redacted server-side when `showCosts` is false. */
  costByStockItemId: Record<string, string | null>;
}) {
  const [breakdown, setBreakdown] = React.useState<BreakdownTarget | null>(null);
  const highlightedRef = React.useRef<HTMLUListElement | null>(null);

  // The deep-linked stock item is scrolled into view once, so arriving from a
  // stock row lands on the right item instead of the top of a long list.
  React.useEffect(() => {
    if (!focusedStockItemId) return;
    const node = document.querySelector(`[data-stock-item-id="${focusedStockItemId}"]`);
    node?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [focusedStockItemId]);

  const productInactive = stock.status !== 'ACTIVE' || stock.productIsArchived;
  const onHand = onHandFigure(stock.figures);

  // Valuation uses the same derived on-hand quantity as the figures above, so
  // the snapshot can never disagree with the rows it summarises.
  const estimatedValue = stock.items.reduce((total, item) => {
    const cost = costByStockItemId[item.stockItemId];
    if (!cost) return total;
    const itemOnHand = onHandFigure(item.figures);
    return total + Number(cost) * itemOnHand.visible;
  }, 0);

  if (!stock.hasStockScope) {
    return (
      <EmptyState
        icon={Boxes}
        title="No stock visibility"
        description="You do not have stock visibility permission for any store, so this product's stock figures cannot be shown."
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold">Stock by variant</h3>
          {productInactive ? (
            <Badge variant="outline" className="border-amber-300 bg-amber-50 text-[10px] font-medium text-amber-700 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-400">
              {stock.status === 'ARCHIVED' || stock.productIsArchived ? 'Archived product' : 'Inactive product'}
            </Badge>
          ) : null}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          Figures are shown as <span className="font-medium">order scope (visible scope)</span> — the same notation and the
          same calculation as the Stock page. Order scope:{' '}
          {stock.scopeLabels.order.length > 0 ? stock.scopeLabels.order.join(', ') : 'none'}. Visible scope:{' '}
          {stock.scopeLabels.stockView.length > 0 ? stock.scopeLabels.stockView.join(', ') : 'none'}.
        </p>
      </div>

      {stock.items.length === 0 ? (
        <EmptyState
          icon={Boxes}
          title="No stock items"
          description="This product has no stock items yet."
        />
      ) : (
        <ul className="space-y-2" ref={highlightedRef}>
          {stock.items.map((item) => (
            <StockItemRow
              key={item.stockItemId}
              variant={item}
              product={{ productId: stock.productId, title: stock.title, axes: stock.axes }}
              onBreakdown={setBreakdown}
              highlighted={focusedStockItemId === item.stockItemId}
              inactive={!item.isActive || productInactive}
              inactiveLabel={
                !item.isActive
                  ? 'Inactive'
                  : stock.status === 'ARCHIVED' || stock.productIsArchived
                    ? 'Archived product'
                    : 'Inactive product'
              }
              detailHref={`/products/${stock.productId}?variant=${item.stockItemId}`}
            />
          ))}
        </ul>
      )}

      <div className="rounded-xl border bg-card p-4">
        <h3 className="text-sm font-semibold">Totals across this product</h3>
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 lg:grid-cols-5">
          <TotalCell label="On hand" value={<ScopedQuantityText value={onHand} />} />
          <TotalCell label="Available" value={<AvailableScopedQuantityText value={stock.figures.available} />} />
          <TotalCell label="Booked" value={<ScopedQuantityText value={stock.figures.booked} />} />
          <TotalCell label="In air" value={<ScopedQuantityText value={stock.figures.inAir} />} />
          <TotalCell label="Incoming transit" value={<ScopedQuantityText value={stock.figures.incomingTransit} />} />
        </dl>
        {showCosts ? (
          <p className="mt-3 border-t pt-3 text-xs text-muted-foreground">
            Estimated stock value (visible scope, current unit cost × on hand):{' '}
            <span className="font-medium text-foreground">{formatMoney(estimatedValue)}</span>. This is an estimate only and
            never rewrites historical costs. Stock movements are in the Activity tab.
          </p>
        ) : (
          <p className="mt-3 border-t pt-3 text-xs text-muted-foreground">
            Stock movements and their history are in the Activity tab. Cost figures are hidden for your permissions.
          </p>
        )}
      </div>

      <StoreBreakdownDialog target={breakdown} onOpenChange={setBreakdown} />
    </div>
  );
}

function TotalCell({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="truncate text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="truncate text-sm font-medium">{value}</dd>
    </div>
  );
}

export type { ProductStockVisibility, ScopedQuantity, StockBucketFigures };
