'use client';
import { StockHint, StockScopeNote } from './order-picker-stock-hint';

import { AlertTriangle, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronsDownUp, ChevronsUpDown, Loader2, PackageSearch, Plus, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { DialogClose, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import type { PickerProductSummary } from '@/features/orders/application/queries/picker';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/utils';
import type { OrderProductPickerApi } from '@/features/orders/ui/hooks/use-order-product-picker';
import {
  AttributeValueChip,
  AttributeValueOption,
  PickerProductImage,
  PickerSelectedLine,
  pickerPreviewImage,
  reachableValuesFor,
} from './order-picker-shared';

/**
 * One product card in the mobile picker.
 *
 * Collapsed, the card is just its picture, base SKU and price — the same
 * identity the desktop list shows. Expanding it reveals the attribute values,
 * the variant selection and the Add action. Each card expands independently
 * within its own column of the two-column layout, so opening one never moves
 * the neighbouring column.
 */
export function renderMobileProductCard(api: OrderProductPickerApi, product: PickerProductSummary) {
  const {
    inStore,
    detail,
    detailLoading,
    detailError,
    choices,
    setChoices,
    available,
    visibleScope,
    ensureDetail,
    resolveVariant,
    addVariant,
    lines,
    expanded,
    toggleProduct,
  } = api;
  /*
   * `product` is the collapsed summary; `current` is the full detail fetched
   * the first time the card is expanded (undefined until it arrives). The
   * collapsed header renders from the summary — its image plus the single
   * unit's price when there is exactly one — and from the detail afterwards,
   * exactly as before.
   */
  const current = detail[product.id];
  const picked = choices[product.id] ?? {};
  const isOpen = expanded.includes(product.id);
  const singleVariant = current && current.axes.length === 0 ? current.variants[0] ?? null : null;
  // Complete selection -> that variant's effective image; a partial selection
  // previews the chosen attribute value's own image; otherwise the product's own.
  const selectedVariant = current ? (singleVariant ?? resolveVariant(current, picked)) : null;
  // undefined while the stock-scopes fetch is in flight (or failed): addVariant
  // refuses unknown figures, so the Add button must not look clickable then.
  // The scopes action always reports a figure per id, so this is transient.
  const selectedAvailable =
    selectedVariant?.stockItemId ? available[selectedVariant.stockItemId] : undefined;
  const previewImage = current ? pickerPreviewImage(current, picked, selectedVariant) : product.imageUrl;
  const priceRange = current ? current.priceRange : product.priceRange;
  const priceText = priceRange
    ? priceRange.min === priceRange.max
      ? formatMoney(priceRange.min)
      : `${formatMoney(priceRange.min)} – ${formatMoney(priceRange.max)}`
    : 'Not set';
  // Collapsed single-unit price, shown until the detail arrives.
  const summarySingle = current ? null : product.singleVariantPrice;

  return (
    <li
      key={product.id}
      data-testid="order-picker-mobile-card"
      data-expanded={isOpen ? 'true' : 'false'}
      /*
       * The list is two independent CSS columns (see the grid below), so this
       * card is an unbreakable block in its own column flow: expanding it makes
       * ITS column taller and pushes only the cards below it in the same
       * column — the neighbouring column keeps its height and positions.
       */
      className="mb-3 flex min-w-0 flex-col break-inside-avoid rounded-xl border border-border/80 bg-card shadow-sm shadow-foreground/[0.02]"
    >
      <div className="aspect-[4/3] w-full overflow-hidden rounded-t-xl bg-muted">
        <PickerProductImage
          src={previewImage}
          alt={`${product.baseSku} product image`}
          className="h-full w-full"
          iconClassName="size-8"
          previewable
        />
      </div>

      <div className="flex min-w-0 flex-col gap-2 p-3">
        <button
          type="button"
          data-testid="order-picker-mobile-card-toggle"
          aria-expanded={isOpen}
          aria-controls={isOpen ? `order-picker-mobile-product-${product.id}` : undefined}
          aria-label={`${product.baseSku} options`}
          onClick={() => toggleProduct(product)}
          className="flex min-w-0 items-start justify-between gap-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="min-w-0">
            {/* The base SKU is the card's identity; the product title is not
                shown here. It is untouched in the order-line data. */}
            <span data-testid="order-picker-product-sku" className="block break-all font-mono text-sm font-semibold leading-snug">
              {product.baseSku}
            </span>
            {/* The effective selling price is green, using the app's success
                colour. An original/list price stays neutral and struck through,
                so the reduced figure is the one that stands out. */}
            <span data-testid="order-picker-effective-price" className="mt-0.5 block break-words text-sm font-bold tabular-nums text-success">
              {selectedVariant ? formatMoney(selectedVariant.unitPrice) : summarySingle ? formatMoney(summarySingle.unitPrice) : priceText}
              {selectedVariant?.discountPrice ? (
                <span className="ml-1 text-xs font-normal text-muted-foreground line-through">{formatMoney(selectedVariant.sellingPrice)}</span>
              ) : summarySingle?.discountPrice ? (
                <span className="ml-1 text-xs font-normal text-muted-foreground line-through">{formatMoney(summarySingle.sellingPrice)}</span>
              ) : null}
            </span>
          </span>
          <ChevronDown className={cn('mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform', isOpen && 'rotate-180 text-primary')} aria-hidden />
        </button>

        {isOpen && current ? (
          <div id={`order-picker-mobile-product-${current.id}`} data-testid="order-picker-mobile-card-body" className="min-w-0 space-y-2">
            {current.attributes.length > 0 ? (
              <div className="min-w-0 space-y-1.5" aria-label={`${current.baseSku} attributes`}>
                {current.attributes.map((attribute) => {
                  const selectableAxis = current.axes.find((axis) => axis.attributeId === attribute.attributeId);
                  const isSelectable = selectableAxis !== undefined;
                  // Keep the existing selectable axis options so every active
                  // variant value remains reachable; descriptive attributes use
                  // the product-specific values from the data map.
                  const values = selectableAxis?.values ?? attribute.values;
                  return (
                    <div key={attribute.attributeId} className="min-w-0">
                      <p className="mb-0.5 break-words text-xs font-semibold text-muted-foreground">{attribute.name}</p>
                      <div className="flex flex-wrap gap-1">
                        {values.map((value) => {
                          if (!isSelectable) {
                            return <AttributeValueChip key={value.id} value={value} />;
                          }
                          const isPicked = picked[attribute.attributeId] === value.id;
                          // Only values some real variant can still combine with
                          // what is already chosen; an impossible combination is
                          // offered as unavailable rather than as a dead end.
                          const reachable = reachableValuesFor(current, picked, attribute.attributeId).has(value.id);
                          return (
                            <AttributeValueOption
                              key={value.id}
                              value={value}
                              picked={isPicked}
                              reachable={reachable}
                              ariaLabel={`Choose ${attribute.name}: ${value.value}`}
                              onSelect={() => {
                                ensureDetail(product);
                                setChoices((state) => ({
                                  ...state,
                                  [current.id]: { ...picked, [attribute.attributeId]: value.id },
                                }));
                              }}
                            />
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : null}

            <div className="space-y-1.5 border-t pt-2">
              {selectedVariant ? (
                <div className="space-y-1 text-xs">
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
                    <span className="max-w-full break-all font-mono text-muted-foreground">SKU {selectedVariant.sku}</span>
                    <StockHint
                      inStore={inStore}
                      available={selectedVariant.stockItemId ? available[selectedVariant.stockItemId] : undefined}
                      visible={selectedVariant.stockItemId ? visibleScope[selectedVariant.stockItemId] : undefined}
                      requested={(lines.find((line) => line.variantId === selectedVariant.id)?.quantity ?? 0) + 1}
                      className="ml-0 max-w-full whitespace-normal break-words"
                    />
                  </div>
                  <StockScopeNote
                    sku={selectedVariant.sku}
                    available={selectedVariant.stockItemId ? available[selectedVariant.stockItemId] : undefined}
                    visible={selectedVariant.stockItemId ? visibleScope[selectedVariant.stockItemId] : undefined}
                    requested={(lines.find((line) => line.variantId === selectedVariant.id)?.quantity ?? 0) + 1}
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
                className="min-h-9 w-full"
                disabled={!selectedVariant || selectedAvailable === undefined}
                onClick={() => {
                  if (!selectedVariant) return;
                  ensureDetail(product);
                  addVariant(current, selectedVariant);
                }}
              >
                <Plus className="size-4" /> Add
              </Button>
            </div>
          </div>
        ) : isOpen ? (
          <div id={`order-picker-mobile-product-${product.id}`} data-testid="order-picker-mobile-card-body" className="min-w-0 space-y-2">
            {detailLoading[product.id] ? (
              <div className="space-y-2" aria-busy="true">
                <Skeleton className="h-3 w-2/3" />
                <Skeleton className="h-8 w-full" />
                <span className="sr-only">Loading product options…</span>
              </div>
            ) : (
              <div className="space-y-2" role="alert">
                <p className="text-xs text-muted-foreground">{detailError[product.id] || 'Could not load this product’s options.'}</p>
                <Button type="button" size="sm" variant="outline" className="min-h-9 w-full" onClick={() => ensureDetail(product)}>
                  Try again
                </Button>
              </div>
            )}
          </div>
        ) : null}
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
    scopesError,
    retryScopes,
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
        {/*
          Sticky header bar owning its close button: title and × sit side by
          side in one aligned row that stays pinned while the list scrolls
          beneath it. (The frame-level close is suppressed for this picker —
          floating over scrolled content is what looked broken before.)
        */}
        <DialogHeader className="sticky top-0 z-20 flex flex-row items-center justify-between gap-3 border-b bg-card px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] text-left">
          <DialogTitle>Add Product</DialogTitle>
          <DialogClose
            aria-label="Close product picker"
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-md opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="size-4" aria-hidden />
          </DialogClose>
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
                  <PickerSelectedLine
                    key={line.variantId}
                    line={line}
                    indicator={
                      available[line.stockItemId] !== undefined && available[line.stockItemId] < line.quantity ? (
                        <Badge variant="info" className="text-xs">
                          Pre-order, short by {line.quantity - Math.max(available[line.stockItemId] ?? 0, 0)}
                        </Badge>
                      ) : null
                    }
                    onDecrease={() => setQuantity(line.variantId, line.quantity - 1)}
                    onIncrease={() => setQuantity(line.variantId, line.quantity + 1)}
                    onRemove={() => setQuantity(line.variantId, 0)}
                  />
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
              placeholder="Search by product name or SKU"
              className="pl-8 pr-9"
              aria-label="Search products"
            />
            {loading ? <Loader2 className="absolute right-2.5 top-1/2 size-4 -translate-y-1/2 animate-spin text-muted-foreground" aria-hidden /> : null}
          </div>
        </div>

        <div className="px-3 py-3">
          {scopesError ? (
            <div className="mb-3 flex items-center gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning-foreground" role="alert">
              <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
              <span className="flex-1">Stock levels could not be checked: {scopesError}</span>
              <Button type="button" size="sm" variant="outline" className="h-7 shrink-0 px-2 text-xs" onClick={retryScopes}>
                Retry
              </Button>
            </div>
          ) : null}
          {loading ? (
            <ul aria-label="Loading products" className="columns-2 gap-3">
              {Array.from({ length: 6 }).map((_, index) => (
                <li key={index} className="mb-3 break-inside-avoid overflow-hidden rounded-xl border">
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
            <EmptyState icon={PackageSearch} title="No products match" description="Try a different search." />
          ) : (
            /*
             * Two INDEPENDENT vertical columns via CSS multi-column layout —
             * deliberately not a grid: grid rows share their height, so
             * expanding one card used to push the neighbouring column's next
             * row down with it. Here each card flows only within its column
             * (`break-inside-avoid`), so expanding a card affects only the
             * cards below it in that same column. DOM order is unchanged
             * (down column one, then column two), keeping reading and keyboard
             * order stable, and every card occupies exactly one column, so an
             * odd final card stays one column wide.
             */
            <ul data-testid="order-picker-mobile-grid" aria-label="Products" className="columns-2 gap-3">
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
          <Button type="button" onClick={() => onOpenChange(false)}>
            <Check className="size-4" /> Done
          </Button>
        </div>
      </div>
    </div>
  );
}
