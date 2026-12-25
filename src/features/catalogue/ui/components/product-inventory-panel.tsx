'use client';

import * as React from 'react';
import { Boxes } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { formatMoney } from '@/lib/money';
import { EmptyState } from '@/components/ui/empty-state';
import { StockItemRow } from '@/features/stock/ui/components/stock-item-row';
import { StoreBreakdownDialog, type BreakdownTarget } from '@/features/stock/ui/components/store-breakdown-dialog';
import { AvailableScopedQuantityText, ScopedQuantityText } from '@/features/stock/ui/components/stock-figure';
import { onHandFigure, type ProductInventoryView, type ScopedQuantity, type StockBucketFigures } from '@/features/stock/shared';

/**
 * The Product Detail Inventory tab.
 *
 * Authorised by `inventory.view` in each store, and by nothing else. It used to
 * read through `getProductStockVisibility`, whose store set is derived from
 * `orders.create` and `inventory.stock.view` — the Stock page's and the order
 * picker's question, not this one's. The result was that a user holding
 * `inventory.view` in a store was shown "No stock visibility", while a user
 * holding only `inventory.stock.view` could read balances the Inventory page
 * would have refused them. The read model is now `getProductInventoryView`,
 * which resolves stores from `inventory.view` assignments on the server and
 * returns only those.
 *
 * The bucket figures themselves are unchanged: they are folded by the same
 * helper the Stock page uses, on hand is still derived from Available + Booked,
 * and inactive stock items, inactive products and archived products still show
 * their history, badged as such.
 *
 * The per-store breakdown arrives with each variant (`byStore`), so the dialog
 * renders immediately and makes no request. When it does need one, it is routed
 * to `productInventoryBreakdownAction` — the action whose permission scope
 * matches this page — rather than to the Stock page's own action.
 */
export function ProductInventoryPanel({
  stock,
  focusedStockItemId,
  showCosts,
  costByStockItemId,
}: {
  /** Read on the server by `getProductInventoryView`. */
  stock: ProductInventoryView;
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

  if (!stock.hasInventoryScope) {
    return (
      <EmptyState
        icon={Boxes}
        title="No inventory visibility"
        description="You do not have Inventory view permission in any store, so this product's store-wise stock cannot be shown."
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
          {/*
            This tab has one store set, so there is no order-scope/visible-scope
            split to explain the way the Stock page has. Name the stores instead:
            they are exactly the ones the server authorised, and nothing else can
            appear anywhere on this panel.
          */}
          Summed across the stores you may view inventory in:{' '}
          <span className="font-medium text-foreground">{stock.storeNames.join(', ')}</span>. Only stores where you hold
          Inventory view are included, and only those stores appear in the per-store breakdown.
        </p>
      </div>

      {stock.items.length === 0 ? (
        <EmptyState icon={Boxes} title="No stock items" description="This product has no stock items yet." />
      ) : (
        <ul className="space-y-2" ref={highlightedRef}>
          {stock.items.map((item) => (
            <StockItemRow
              key={item.stockItemId}
              variant={item}
              product={{ productId: stock.productId, title: stock.title, axes: stock.axes }}
              onBreakdown={(target) =>
                setBreakdown({
                  ...target,
                  // Authorised per store on the server and already loaded, so the
                  // dialog renders without a second request under a different
                  // permission.
                  source: 'inventory',
                  prefetchedStores: item.byStore.map((store) => ({
                    storeId: store.storeId,
                    storeName: store.storeName,
                    available: store.available,
                    booked: store.booked,
                    inAir: store.inAir,
                    incomingTransit: store.incomingTransit,
                  })),
                })
              }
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
            Estimated stock value (current unit cost × on hand):{' '}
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

export type { ProductInventoryView, ScopedQuantity, StockBucketFigures };
