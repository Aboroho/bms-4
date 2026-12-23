'use client';

import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { QuickViewMatrix, type QuickViewBucket } from '@/components/shared/quick-view-matrix';
import type { StockProductRow, StockVariantRow } from '@/features/stock/shared';
import { MatrixValue } from './stock-figure';

type StockMatrixVariant = StockVariantRow & { key: string };

/** Quick view lists only the sellable figure — the other buckets live on rows and in the Stores breakdown. */
const AVAILABLE_BUCKET: Array<QuickViewBucket<StockMatrixVariant>> = [
  {
    key: 'available',
    label: 'Available',
    render: (variant) => <MatrixValue value={variant.figures.available} emphasis />,
  },
];

/**
 * Read-only stock matrix for a base product with at most two attribute
 * dimensions. Each cell shows the Available quantity as `order scope (visible
 * scope)`; an empty cell has no variant for that combination. Store-wise
 * detail stays in the separate Stores breakdown dialog.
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
        <div className="space-y-2">
          <QuickViewMatrix
            axes={product.axes}
            variants={product.variants.map((variant) => ({ ...variant, key: variant.stockItemId }))}
            buckets={AVAILABLE_BUCKET}
            hiddenValueIds={hiddenValueIds}
          />
          <p className="text-xs text-muted-foreground">
            Available shown as order scope (visible scope). Store-wise detail lives in the Stores breakdown.
          </p>
        </div>
      ) : null}
    </ResponsiveDialog>
  );
}
