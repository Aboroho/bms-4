import { cn } from '@/lib/utils';
import { scopedAvailableClass } from '@/features/inventory/ui/stock-classes';
import { BucketCellsGrid, type RowBucketCell } from '@/components/shared/product-variant-rows';
import { STOCK_PAGE_BUCKETS, stockFigureOf, type StockBucketFigures, type StockFigureKey, type ScopedQuantity } from '@/features/stock/shared';

/**
 * `order scope (visible scope)` — the notation every quantity on the Stock
 * page uses. The first number is the sum across the user's order-creation
 * stores; the parenthetical number is the deduplicated union of order-creation
 * and stock-visibility stores, so a store in both is only ever counted once.
 */
export function ScopedQuantityText({ value }: { value: ScopedQuantity }) {
  return (
    <span className="tabular-nums" title="Order scope (visible scope)">
      {value.order} <span className="text-muted-foreground">({value.visible})</span>
    </span>
  );
}

/** The sellable figure carries the green/bold emphasis everywhere it shows. */
export function AvailableScopedQuantityText({ value }: { value: ScopedQuantity }) {
  return (
    <span className={cn('tabular-nums', scopedAvailableClass(value))} title="Order scope (visible scope)">
      {value.order} <span className="text-muted-foreground font-normal">({value.visible})</span>
    </span>
  );
}

/**
 * The Stock page's row cells — by default exactly the four Stock buckets
 * (Available, Booked, In air, Incoming transit). Every figure keeps the
 * `order (visible)` notation. Inventory surfaces render their own cells from
 * the inventory read model instead of calling this.
 */
export function stockBucketCells(
  figures: StockBucketFigures,
  buckets: ReadonlyArray<{ key: StockFigureKey; label: string }> = STOCK_PAGE_BUCKETS,
): RowBucketCell[] {
  return buckets.map((bucket) => {
    const value = stockFigureOf(figures, bucket.key);
    return {
      key: bucket.key,
      label: bucket.label,
      value: bucket.key === 'available' ? <AvailableScopedQuantityText value={value} /> : <ScopedQuantityText value={value} />,
    };
  });
}

export function StockBucketGrid({
  figures,
  columns = 2,
  showLabels = true,
}: {
  figures: StockBucketFigures;
  /** 2 on phones, 5 from `lg` up so the ten figures stay readable. */
  columns?: 2 | 4 | 5;
  showLabels?: boolean;
}) {
  const cells = stockBucketCells(figures);
  return <BucketCellsGrid cells={showLabels ? cells : cells.map((cell) => ({ ...cell, label: '' }))} columns={columns} />;
}

/** One bucket value as `order (visible)`, used inside the quick-view matrix. */
export function MatrixValue({ value, emphasis = false }: { value: ScopedQuantity; emphasis?: boolean }) {
  const tone = emphasis ? scopedAvailableClass(value) : value.order === 0 && value.visible === 0 ? 'text-muted-foreground' : undefined;
  return (
    <span className={cn('tabular-nums', tone)}>
      {value.order} <span className="text-muted-foreground font-normal">({value.visible})</span>
    </span>
  );
}
