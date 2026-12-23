'use client';

import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { QuickViewMatrix, type QuickViewBucket } from '@/components/shared/quick-view-matrix';
import { STOCK_BUCKETS, type StockProductRow, type StockVariantRow } from '@/features/stock/shared';
import { MatrixValue } from './stock-figure';

type StockMatrixVariant = StockVariantRow & { key: string };

const BUCKETS: Array<QuickViewBucket<StockMatrixVariant>> = STOCK_BUCKETS.map((bucket) => ({
  key: bucket.key,
  label: bucket.label,
  render: (variant) => <MatrixValue value={variant.figures[bucket.key]} emphasis={bucket.key === 'available'} />,
}));

/**
 * Read-only stock matrix for a base product with at most two attribute
 * dimensions. Each cell lists the buckets as `order scope (visible scope)`;
 * an empty cell has no variant for that combination. Store-wise detail stays
 * in the separate Stores breakdown dialog.
 */
export function QuickViewDialog({
  product,
  hiddenValueIds,
  onOpenChange,
}: {
  product: StockProductRow | null;
  /** Values the active attribute filters have excluded, so the matrix agrees with the list. */
  hiddenValueIds?: ReadonlySet<string>;
  onOpenChange: (product: StockProductRow | null) => void;
}) {
  return (
    <ResponsiveDialog
      open={product !== null}
      onOpenChange={(open) => {
        if (!open) onOpenChange(null);
      }}
      title="Quick view"
      description={product ? `${product.title} · ${product.baseSku}` : undefined}
      mobileDefaultHeight={0.8}
      maxWidth="max-w-3xl"
      footer={null}
    >
      {product ? (
        <QuickViewMatrix
          axes={product.axes}
          variants={product.variants.map((variant) => ({ ...variant, key: variant.stockItemId }))}
          buckets={BUCKETS}
          hiddenValueIds={hiddenValueIds}
        />
      ) : null}
    </ResponsiveDialog>
  );
}
