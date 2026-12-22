'use client';
import { StockHint, StockScopeNote } from './order-picker-stock-hint';

import { AlertTriangle, Check, ChevronLeft, ChevronRight, ChevronsDownUp, ChevronsUpDown, Loader2, Minus, PackageSearch, Plus, Search, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import type { PickerProduct } from '@/features/orders/application/queries/picker';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/utils';
import type { OrderProductPickerApi } from '@/features/orders/ui/hooks/use-order-product-picker';

  export function renderMobileProductCard(api: OrderProductPickerApi, product: PickerProduct) {
  const {
    inStore,
    detail,
    choices,
    setChoices,
    available,
    visibleScope,
    ensureDetail,
    resolveVariant,
    addVariant,
    lines,
  } = api;
    const current = detail[product.id] ?? product;
    const picked = choices[current.id] ?? {};
    const resolved = current.axes.length === 0 ? current.variants[0] ?? null : resolveVariant(current, picked);
    const priceText = current.priceRange
      ? current.priceRange.min === current.priceRange.max
        ? formatMoney(current.priceRange.min)
        : `${formatMoney(current.priceRange.min)} – ${formatMoney(current.priceRange.max)}`
      : 'Not set';

    return (
      <li
        key={current.id}
        data-testid="order-picker-mobile-card"
        style={{ flex: '1 1 8.25rem', minWidth: 'min(100%, 8.25rem)' }}
        className="flex min-w-0 flex-col rounded-xl border border-border/80 bg-card shadow-sm shadow-foreground/[0.02]"
      >
        <div className="aspect-[4/3] w-full overflow-hidden rounded-t-xl bg-muted">
          {current.imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img loading="lazy" decoding="async" src={current.imageUrl} alt={`${current.title} product image`} className="h-full w-full object-cover" />
          ) : (
            <span className="flex h-full w-full items-center justify-center text-muted-foreground">
              <PackageSearch className="size-8" aria-hidden />
            </span>
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-2.5 p-3">
          <div className="min-w-0">
            <p className="break-all font-mono text-sm font-semibold leading-snug">{current.baseSku}</p>
            <p className="mt-0.5 break-words text-xs text-muted-foreground">{current.title}</p>
          </div>

          <div className="min-w-0 border-y py-2">
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Price</p>
            <p className="break-words text-base font-bold tabular-nums">
              {resolved ? formatMoney(resolved.unitPrice) : priceText}
              {resolved?.discountPrice ? (
                <span className="ml-1 text-xs font-normal text-muted-foreground line-through">{formatMoney(resolved.sellingPrice)}</span>
              ) : null}
            </p>
          </div>

          {current.attributes.length > 0 ? (
            <div className="min-w-0 space-y-2" aria-label={`${current.title} attributes`}>
              {current.attributes.map((attribute) => {
                const selectableAxis = current.axes.find((axis) => axis.attributeId === attribute.attributeId);
                const isSelectable = selectableAxis !== undefined;
                // Keep the existing selectable axis options so every active
                // variant value remains reachable; descriptive attributes use
                // the product-specific values from the data map.
                const values = selectableAxis?.values ?? attribute.values;
                return (
                  <div key={attribute.attributeId} className="min-w-0">
                    <p className="mb-1 break-words text-xs font-semibold text-muted-foreground">{attribute.name}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {values.map((value) => {
                        if (!isSelectable) {
                          return (
                            <span key={value.id} className="max-w-full rounded-full border bg-muted/40 px-2 py-1 text-xs leading-tight break-words">
                              {value.value}
                            </span>
                          );
                        }
                        const isPicked = picked[attribute.attributeId] === value.id;
                        const reachable = current.variants.some((variant) => variant.attributeValueIds.includes(value.id));
                        const swatch = current.variants.find(
                          (variant) => variant.attributeValueIds.includes(value.id) && variant.imageUrl,
                        )?.imageUrl;
                        return (
                          <button
                            key={value.id}
                            type="button"
                            disabled={!reachable}
                            aria-pressed={isPicked}
                            aria-label={`Choose ${attribute.name}: ${value.value}`}
                            onClick={() => {
                              ensureDetail(current);
                              setChoices((state) => ({
                                ...state,
                                [current.id]: { ...picked, [attribute.attributeId]: value.id },
                              }));
                            }}
                            className={cn(
                              'inline-flex min-h-9 max-w-full items-center gap-1 rounded-full border px-2 py-1 text-xs leading-tight font-medium break-words transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                              isPicked ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:border-primary/35 hover:bg-primary/[0.04]',
                              !reachable && 'cursor-not-allowed opacity-40',
                            )}
                          >
                            {swatch ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img loading="lazy" decoding="async" src={swatch} alt="" className="size-4 shrink-0 rounded-full border object-cover" />
                            ) : null}
                            <span className="break-words">{value.value}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}

          <div className="mt-auto space-y-2 border-t pt-2">
            {resolved ? (
              <div className="space-y-1 text-xs">
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
                  <span className="max-w-full break-all font-mono text-muted-foreground">SKU {resolved.sku}</span>
                  <StockHint
                    inStore={inStore}
                    available={resolved.stockItemId ? available[resolved.stockItemId] : undefined}
                    visible={resolved.stockItemId ? visibleScope[resolved.stockItemId] : undefined}
                    requested={(lines.find((line) => line.variantId === resolved.id)?.quantity ?? 0) + 1}
                    className="ml-0 max-w-full whitespace-normal break-words"
                  />
                </div>
                <StockScopeNote
                  sku={resolved.sku}
                  available={resolved.stockItemId ? available[resolved.stockItemId] : undefined}
                  visible={resolved.stockItemId ? visibleScope[resolved.stockItemId] : undefined}
                  requested={(lines.find((line) => line.variantId === resolved.id)?.quantity ?? 0) + 1}
                  inStore={inStore}
                />
              </div>
            ) : (
              <p className="min-h-8 text-xs leading-snug text-muted-foreground">
                {Object.keys(picked).length === 0 ? 'Choose each attribute to select a variant.' : 'Choose a valid combination.'}
              </p>
            )}
            <Button
              type="button"
              size="sm"
              className="min-h-11 w-full"
              disabled={!resolved}
              onClick={() => {
                if (!resolved) return;
                ensureDetail(current);
                addVariant(current, resolved);
              }}
            >
              <Plus className="size-4" /> Add
            </Button>
          </div>
        </div>
      </li>
    );
}

export function OrderPickerMobileBody({ api }: { api: OrderProductPickerApi }) {
  const {
    inStore,
    query,
    setQuery,
    page,
    setPage,
    loading,
    rows,
    pageCount,
    error,
    available,
    panelOpen,
    setPanelOpen,
    setQuantity,
    totalUnits,
    shortLineCount,
    onOpenChange,
    lines,
  } = api;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div data-testid="order-picker-mobile-scroll" className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
        <DialogHeader className="border-b px-4 pb-3 pr-12 pt-[max(0.75rem,env(safe-area-inset-top))] text-left">
          <DialogTitle>Add Product</DialogTitle>
        </DialogHeader>

        <div className="border-b bg-muted/20">
          <button
            type="button"
            onClick={() => setPanelOpen((value) => !value)}
            aria-expanded={panelOpen}
            aria-controls={panelOpen ? 'order-picker-mobile-selected-items' : undefined}
            className="flex min-h-12 w-full items-center justify-between px-3 py-2.5 text-sm transition-colors hover:bg-primary/[0.035] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <span className="font-medium">
              Selected items
              <span className="ml-1.5 font-normal text-muted-foreground">
                {lines.length} {lines.length === 1 ? 'line' : 'lines'} · {totalUnits} units
              </span>
            </span>
            {panelOpen ? <ChevronsDownUp className="size-4 text-muted-foreground" /> : <ChevronsUpDown className="size-4 text-muted-foreground" />}
          </button>
          {panelOpen ? (
            <div id="order-picker-mobile-selected-items" className="space-y-1 px-3 pb-3">
              {lines.length === 0 ? (
                <p className="text-xs text-muted-foreground">Nothing selected yet.</p>
              ) : (
                lines.map((line) => (
                  <div key={line.variantId} className="flex min-w-0 items-center gap-2 rounded-xl border border-border/80 bg-background p-2">
                    {line.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img loading="lazy" decoding="async" src={line.imageUrl} alt="" className="size-9 shrink-0 rounded border object-cover" />
                    ) : (
                      <span className="flex size-9 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                        <PackageSearch className="size-4" aria-hidden />
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-xs font-medium">{line.productTitle}</p>
                      <p className="flex flex-wrap items-center gap-1">
                        <span className="break-all font-mono text-xs text-muted-foreground">{line.sku}</span>
                        {line.chips.map((chip) => <Badge key={chip} variant="secondary" className="max-w-full whitespace-normal break-words text-xs">{chip}</Badge>)}
                        {available[line.stockItemId] !== undefined && available[line.stockItemId] < line.quantity ? (
                          <Badge variant="info" className="text-xs">
                            Pre-order, short by {line.quantity - Math.max(available[line.stockItemId] ?? 0, 0)}
                          </Badge>
                        ) : null}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button type="button" size="icon-sm" variant="outline" onClick={() => setQuantity(line.variantId, line.quantity - 1)} aria-label={`Decrease ${line.sku}`}>
                        <Minus className="size-3" />
                      </Button>
                      <span className="w-7 text-center text-xs tabular-nums">{line.quantity}</span>
                      <Button type="button" size="icon-sm" variant="outline" onClick={() => setQuantity(line.variantId, line.quantity + 1)} aria-label={`Increase ${line.sku}`}>
                        <Plus className="size-3" />
                      </Button>
                      <Button type="button" size="icon-sm" variant="ghost" className="text-muted-foreground hover:text-destructive" onClick={() => setQuantity(line.variantId, 0)} aria-label={`Remove ${line.sku}`}>
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : null}
        </div>

        <div className="border-b px-3 py-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search by SKU"
              className="pl-8 pr-9"
              aria-label="Search products by SKU"
            />
            {loading ? <Loader2 className="absolute right-2.5 top-1/2 size-4 -translate-y-1/2 animate-spin text-muted-foreground" aria-hidden /> : null}
          </div>
        </div>

        <div className="px-3 py-3">
          {loading ? (
            <ul aria-label="Loading products" className="flex flex-wrap gap-3">
              {Array.from({ length: 6 }).map((_, index) => (
                <li key={index} style={{ flex: '1 1 8.25rem', minWidth: 'min(100%, 8.25rem)' }} className="overflow-hidden rounded-xl border">
                  <Skeleton className="aspect-[4/3] w-full" />
                  <div className="space-y-2 p-3">
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-3 w-full" />
                    <Skeleton className="h-10 w-full" />
                  </div>
                </li>
              ))}
            </ul>
          ) : error ? (
            <p className="py-6 text-center text-sm text-destructive">{error}</p>
          ) : rows.length === 0 ? (
            <EmptyState icon={PackageSearch} title="No products match" description="Try a different SKU search." />
          ) : (
            <ul data-testid="order-picker-mobile-grid" aria-label="Products" className="flex flex-wrap gap-3">
              {rows.map((product) => renderMobileProductCard(api, product))}
            </ul>
          )}
        </div>

        {shortLineCount > 0 && !inStore ? (
          <div className="mx-3 mb-3 flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-2 text-xs">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
            <p>
              <span className="font-medium">{shortLineCount} {shortLineCount === 1 ? 'line is' : 'lines are'} beyond available stock.</span>{' '}
              The order is saved as a Pre-order: no units are booked, and it cannot advance until the stock arrives.
            </p>
          </div>
        ) : null}
      </div>

      <div data-testid="order-picker-mobile-actions" className="sticky bottom-0 z-10 flex shrink-0 flex-col gap-2 border-t bg-card px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="flex items-center justify-between gap-2 text-sm">
          <span className="font-medium">{lines.length} {lines.length === 1 ? 'item' : 'items'} selected</span>
          <span className="text-xs text-muted-foreground">{totalUnits} units</span>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            <Button type="button" variant="outline" size="icon-sm" onClick={() => setPage((current) => Math.max(1, current - 1))} disabled={page <= 1 || loading} aria-label="Previous page">
              <ChevronLeft className="size-4" />
            </Button>
            <span className="text-xs tabular-nums text-muted-foreground">{page} / {pageCount}</span>
            <Button type="button" variant="outline" size="icon-sm" onClick={() => setPage((current) => Math.min(pageCount, current + 1))} disabled={page >= pageCount || loading} aria-label="Next page">
              <ChevronRight className="size-4" />
            </Button>
          </div>
          <Button type="button" className="min-h-10" onClick={() => onOpenChange(false)}>
            <Check className="size-4" /> Done
          </Button>
        </div>
      </div>
    </div>
  );
}
