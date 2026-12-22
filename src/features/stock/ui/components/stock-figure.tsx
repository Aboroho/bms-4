import { STOCK_BUCKETS, type StockBucketFigures, type ScopedQuantity } from '@/features/stock/shared';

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

export function StockBucketGrid({
  figures,
  columns = 2,
  showLabels = true,
}: {
  figures: StockBucketFigures;
  /** 2 on phones, 4 from `sm` up so one product stays one scan line. */
  columns?: 2 | 4;
  showLabels?: boolean;
}) {
  const grid = columns === 4 ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-2';
  return (
    <dl className={`grid ${grid} gap-x-3 gap-y-1.5`}>
      {STOCK_BUCKETS.map((bucket) => (
        <div key={bucket.key} className="min-w-0">
          {showLabels ? (
            <dt className="truncate text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{bucket.label}</dt>
          ) : null}
          <dd className="truncate text-sm font-medium">
            <ScopedQuantityText value={figures[bucket.key]} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** One bucket value as `order (visible)`, used inside the quick-view matrix. */
export function MatrixValue({ value }: { value: ScopedQuantity }) {
  if (value.order === 0 && value.visible === 0) return <span className="text-muted-foreground">0 (0)</span>;
  return (
    <span className="tabular-nums">
      {value.order} <span className="text-muted-foreground">({value.visible})</span>
    </span>
  );
}
