'use client';

import * as React from 'react';
import { Button } from '@/components/ui/button';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { PreviewableImage } from '@/components/shared/image-preview';
import { QuickViewMatrix, type QuickViewBucket } from '@/components/shared/quick-view-matrix';
import { MatrixValue } from '@/features/stock/ui/components/stock-figure';
import { formatMoney } from '@/lib/money';
import { getProductQuickViewAction } from '@/features/catalogue/server/actions';
import type { ProductQuickView, ProductQuickViewVariant } from '@/features/catalogue/domain/product-grid';

type MatrixVariant = ProductQuickViewVariant & { key: string };

/**
 * Product List quick view: one lazily loaded, bounded request for the
 * selected product, rendered through the same `QuickViewMatrix` the Stock
 * and Inventory pages use — so one, two and more axes, sparse combinations
 * (rendered empty, never invented) and regular products all behave alike.
 *
 * The detail (variants, prices and — under `inventory.stock.view` — the
 * Stock page's Available figures) is fetched only when the dialog opens,
 * cached per product in the caller's session cache, and re-opening the same
 * product is free. A response that lands after the dialog closed or moved
 * to another product is discarded by the effect cleanup, so it can never
 * paint the wrong product. Failures keep the dialog usable with a retry;
 * nothing here navigates.
 */
export function ProductQuickViewDialog({
  product,
  cache,
  onClose,
}: {
  /** The card's summary for the product being viewed, or null when closed. */
  product: { id: string; title: string; baseSku: string; primaryImage: string | null } | null;
  /** Successful loads, keyed by product id, owned by the page session. */
  cache: React.MutableRefObject<Map<string, ProductQuickView>>;
  onClose: () => void;
}) {
  const [data, setData] = React.useState<ProductQuickView | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [retryNonce, setRetryNonce] = React.useState(0);
  const productId = product?.id ?? null;

  React.useEffect(() => {
    if (!productId) return;
    const cached = cache.current.get(productId);
    if (cached) {
      setData(cached);
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setData(null);
    void getProductQuickViewAction({ productId })
      .then((result) => {
        if (cancelled) return;
        if (result.ok && result.data) {
          cache.current.set(productId, result.data);
          setData(result.data);
        } else {
          setError(result.ok ? 'This product could not be loaded.' : result.error || 'This product could not be loaded.');
        }
      })
      .catch(() => {
        if (!cancelled) setError('This product could not be loaded.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [productId, retryNonce, cache]);

  const variants: MatrixVariant[] = (data?.variants ?? []).map((variant) => ({ ...variant, key: variant.stockItemId }));
  const priceBucket: QuickViewBucket<MatrixVariant> = {
    key: 'price',
    label: 'Price',
    render: (variant) => (
      <span className="tabular-nums">
        {formatMoney(variant.price)}
        {variant.listPrice ? <span className="ml-1 text-muted-foreground line-through">{formatMoney(variant.listPrice)}</span> : null}
      </span>
    ),
  };
  const buckets: Array<QuickViewBucket<MatrixVariant>> =
    data?.availableByStockItemId != null
      ? [
          {
            key: 'available',
            label: 'Available',
            render: (variant) => (
              <MatrixValue value={data.availableByStockItemId![variant.stockItemId] ?? { order: 0, visible: 0 }} emphasis />
            ),
          },
          priceBucket,
        ]
      : [priceBucket];

  return (
    <ResponsiveDialog
      open={product !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Quick view"
      description={product ? `${product.title} · ${product.baseSku}` : undefined}
      mobileDefaultHeight={0.8}
      maxWidth="max-w-3xl"
      footer={null}
    >
      {product ? (
        <div className="space-y-3">
          {loading ? (
            <p role="status" className="py-8 text-center text-sm text-muted-foreground">
              Loading product…
            </p>
          ) : error ? (
            <div className="space-y-3 py-6 text-center">
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
              <Button type="button" size="sm" variant="outline" onClick={() => setRetryNonce((nonce) => nonce + 1)}>
                Retry
              </Button>
            </div>
          ) : data ? (
            <>
              <div className="flex items-center gap-3">
                <PreviewableImage
                  src={data.imageUrl ?? product.primaryImage}
                  alt={`${data.title} image`}
                  className="size-14 shrink-0"
                />
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">{data.title}</p>
                  <p className="break-all font-mono text-xs text-muted-foreground">{data.baseSku}</p>
                </div>
              </div>

              {variants.length > 0 ? (
                <QuickViewMatrix axes={data.axes} variants={variants} buckets={buckets} />
              ) : (
                <p className="rounded-md border border-border px-3 py-2 text-xs text-muted-foreground">
                  {data.reason ?? 'This product has no active sellable variant.'}
                </p>
              )}

              {data.availableByStockItemId != null ? (
                <p className="text-xs text-muted-foreground">Available shown as order scope (visible scope).</p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Stock quantities are hidden without stock-view permission in an assigned store.
                </p>
              )}
            </>
          ) : null}
        </div>
      ) : null}
    </ResponsiveDialog>
  );
}
