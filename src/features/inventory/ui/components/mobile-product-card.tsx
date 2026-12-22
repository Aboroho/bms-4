'use client';

import * as React from 'react';
import Link from 'next/link';
import { ChevronDown, Package } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { ProductStockRow } from '@/features/inventory/application/queries/stock-list';
import { StockByStore, StockFigure, StockIndicator, StockValueChip, availableClass } from '@/features/inventory/ui/components/inventory-indicators';
import { can } from '@/lib/auth/authorize';

/** Compact mobile product card used by search and inventory surfaces. */
export function MobileProductCard({
  row,
  showCosts,
  showInTransit,
  canAdjust,
  canTransfer,
  canViewMovements,
  defaultOpen = false,
  showCatalogueLink = true,
}: {
  row: ProductStockRow;
  showCosts: boolean;
  showInTransit: boolean;
  canAdjust: boolean;
  canTransfer: boolean;
  canViewMovements: boolean;
  defaultOpen?: boolean;
  /** Show a clear link to the product catalogue page. */
  showCatalogueLink?: boolean;
}) {
  const [open, setOpen] = React.useState(defaultOpen);
  return (
    <div className="rounded-xl border bg-card">
      <div className="flex items-start gap-2.5 p-3">
        {row.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img loading="lazy" decoding="async" src={row.imageUrl} alt="" className="size-10 shrink-0 rounded border object-cover" />
        ) : (
          <span className="flex size-10 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
            <Package className="size-4" aria-hidden />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="break-words text-[15px] font-semibold leading-snug">{row.title}</p>
              <p className="break-all font-mono text-xs text-muted-foreground">{row.baseSku}</p>
            </div>
            {showCatalogueLink ? (
              <Link
                href={`/products/${row.productId}`}
                data-touch-target="true"
                className="inline-flex shrink-0 items-center text-xs font-medium text-primary underline-offset-4 hover:underline"
              >
                View product
              </Link>
            ) : null}
          </div>
          <div className="mt-1.5 flex flex-wrap items-baseline gap-1.5">
            <StockIndicator status={row.status} compact />
            {/* One emphasised figure: how many units can actually be sold. */}
            <span className={cn('text-xl font-bold leading-none tabular-nums', availableClass(row.available))}>{row.available}</span>
            <span className="text-xs text-muted-foreground">available</span>
          </div>
        </div>
        {showCosts ? <StockValueChip value={row.stockValue} available={row.available} compact /> : null}
      </div>

      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        className="flex w-full items-center justify-center gap-1.5 border-t bg-muted/30 px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} aria-hidden />
        {open ? 'Hide stock detail' : 'Stock detail and actions'}
      </button>

      {open ? (
        <div className="space-y-3 border-t bg-muted/20 p-3">
          <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
            <StockFigure label="On hand" value={row.onHand} />
            <StockFigure label="Booked" value={row.booked} />
            <StockFigure label="Available" value={row.available} highlight={availableClass(row.available)} />
            <StockFigure label="Damaged" value={row.damaged} />
            {showInTransit ? <StockFigure label="In transit" value={row.inTransit} /> : null}
          </dl>

          {row.variants.length > 0 ? (
            <div className="space-y-1.5">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Variants</p>
              {row.variants.map((variant) => (
                <div key={variant.stockItemId} className="rounded-lg border bg-card p-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      {variant.attributes.length > 0 ? (
                        <p className="break-words text-sm font-medium leading-snug">{variant.attributes.join(' · ')}</p>
                      ) : null}
                      <p className="break-all font-mono text-xs text-muted-foreground">{variant.sku}</p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <StockIndicator status={variant.status} compact />
                      <span className={cn('text-base font-bold leading-none tabular-nums', availableClass(variant.available))}>
                        {variant.available} <span className="text-xs font-normal text-muted-foreground">available</span>
                      </span>
                    </div>
                  </div>
                  <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
                    <StockFigure label="On hand" value={variant.onHand} />
                    <StockFigure label="Booked" value={variant.booked} />
                    <StockFigure
                      label="Available"
                      value={variant.available}
                      highlight={availableClass(variant.available)}
                    />
                    <StockFigure label="Damaged" value={variant.damaged} />
                    {showInTransit ? (
                      <div className="flex min-w-0 flex-col">
                        <dt className="text-xs uppercase tracking-wide text-muted-foreground">
                          In transit
                        </dt>
                        <dd className="tabular-nums">
                          {variant.incomingTransit + variant.outgoingTransit}
                          {variant.incomingTransit + variant.outgoingTransit > 0 ? (
                            <span className="block text-xs text-muted-foreground">
                              {variant.incomingTransit} in ·{" "}
                              {variant.outgoingTransit} out
                            </span>
                          ) : null}
                        </dd>
                      </div>
                    ) : null}
                  </dl>
                  <StockByStore variant={variant} canViewMovements={canViewMovements} />
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {canAdjust ? (
                      <Button asChild size="sm" variant="warning" className="h-8">
                        <Link href="/inventory/adjustments#new-adjustment">Adjust</Link>
                      </Button>
                    ) : null}
                    {canTransfer ? (
                      <Button asChild size="sm" variant="soft" className="h-8">
                        <Link href={`/transfers/new?variantId=${variant.stockItemId}`}>Transfer</Link>
                      </Button>
                    ) : null}
                    {canViewMovements ? (
                      <Button asChild size="sm" variant="outline" className="h-8">
                        <Link href={`/inventory/variants/${variant.stockItemId}/movements`}>Movements</Link>
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          <div className="flex flex-wrap gap-1.5">
            {canAdjust ? (
              <Button asChild size="sm" variant="warning" className="h-8">
                <Link href="/inventory/adjustments#new-adjustment">Adjust</Link>
              </Button>
            ) : null}
            {canTransfer ? (
              <Button asChild size="sm" variant="soft" className="h-8">
                <Link href={`/transfers/new?productId=${row.productId}`}>Transfer</Link>
              </Button>
            ) : null}
            {showCatalogueLink ? (
              <Button asChild size="sm" variant="outline" className="h-8">
                <Link href={`/products/${row.productId}`}>View product</Link>
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
