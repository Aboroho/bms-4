'use client';

import {AlertTriangle, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronsDownUp, ChevronsUpDown, Loader2, PackageSearch, Plus, Search} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { EmptyState } from '@/components/ui/empty-state';
import {
  AttributeValueOption,
  PickerProductImage,
  PickerSelectedLine,
  effectiveProductImage,
  pickerPreviewImage,
  reachableValuesFor,
} from './order-picker-shared';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/utils';
import type { OrderProductPickerApi } from '@/features/orders/ui/hooks/use-order-product-picker';

import { StockHint, StockScopeNote } from './order-picker-stock-hint';
import { can } from '@/lib/auth/authorize';

export function OrderPickerDesktopBody({ api }: { api: OrderProductPickerApi }) {
  const {
    inStore,
    query,
    setQuery,
    categoryId,
    setCategoryId,
    brandId,
    setBrandId,
    availability,
    setAvailability,
    page,
    setPage,
    loading,
    rows,
    pageCount,
    error,
    expanded,
    detail,
    detailLoading,
    detailError,
    ensureDetail,
    choices,
    setChoices,
    available,
    visibleScope,
    scopesError,
    retryScopes,
    panelOpen,
    setPanelOpen,
    toggleProduct,
    resolveVariant,
    addVariant,
    setQuantity,
    totalUnits,
    shortLineCount,
    onOpenChange,
    lines,
    categories,
    brands,
  } = api;
  return (
      /*
       * On desktop, the shell provides the frame and this flex column reserves
       * the results list as the only scrolling region beneath the filters.
       */
      <div className="flex min-h-0 flex-1 flex-col">
        {/* Selected items stay pinned here so reopening the picker shows them. */}
        <div className="border-b bg-muted/20">
          <button
            type="button"
            onClick={() => setPanelOpen((value) => !value)}
            aria-expanded={panelOpen}
            aria-controls={panelOpen ? 'order-picker-selected-items' : undefined}
            className="flex min-h-12 w-full items-center justify-between px-4 py-2.5 text-sm transition-colors hover:bg-primary/[0.035] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring md:px-6"
          >
            <span className="font-medium">
              Selected items
              <span className="ml-1.5 font-normal text-muted-foreground">
                {lines.length} {lines.length === 1 ? 'line' : 'lines'} · {totalUnits} units
              </span>
            </span>
            {panelOpen ? (
              <ChevronsDownUp className="size-4 text-muted-foreground" />
            ) : (
              <ChevronsUpDown className="size-4 text-muted-foreground" />
            )}
          </button>
          {panelOpen ? (
            <div id="order-picker-selected-items" className="max-h-44 space-y-1 overflow-y-auto px-4 pb-3 md:px-6">
              {lines.length === 0 ? (
                <p className="text-xs text-muted-foreground">Nothing selected yet.</p>
              ) : (
                lines.map((line) => (
                  <PickerSelectedLine
                    key={line.variantId}
                    line={line}
                    /*
                     * Only once the figure has arrived AND it falls short.
                     * An unanswered availability call used to paint every
                     * selected line as a pre-order.
                     */
                    indicator={
                      available[line.stockItemId] !== undefined && available[line.stockItemId] < line.quantity ? (
                        visibleScope[line.stockItemId] !== undefined && line.quantity > visibleScope[line.stockItemId] ? (
                          <Badge variant="destructive" className="text-xs">
                            Pre-order, short everywhere
                          </Badge>
                        ) : (
                          <Badge variant="info" className="text-xs">
                            On hold · transfer requested
                          </Badge>
                        )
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

        <div className="space-y-2 border-b px-4 py-3 md:px-6">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search by product name or SKU"
              className="pl-8"
              aria-label="Search products"
            />
          </div>
          {/* Three selects side by side are unreadable on a phone; stack them. */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <Select value={categoryId || 'all'} onValueChange={(value) => setCategoryId(value === 'all' ? '' : value)}>
              <SelectTrigger aria-label="Filter by category">
                <SelectValue placeholder="Category" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All categories</SelectItem>
                {categories.map((category) => (
                  <SelectItem key={category.id} value={category.id}>
                    {category.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={brandId || 'all'} onValueChange={(value) => setBrandId(value === 'all' ? '' : value)}>
              <SelectTrigger aria-label="Filter by brand">
                <SelectValue placeholder="Brand" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All brands</SelectItem>
                {brands.map((brand) => (
                  <SelectItem key={brand.id} value={brand.id}>
                    {brand.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={availability || 'all'} onValueChange={(value) => setAvailability(value === 'all' ? '' : value)}>
              <SelectTrigger aria-label="Filter by availability">
                <SelectValue placeholder="Availability" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Any availability</SelectItem>
                <SelectItem value="IN_STOCK">In stock</SelectItem>
                <SelectItem value="OUT_OF_STOCK">Out of stock</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-3 md:px-6">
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
            <div className="space-y-2">
              {Array.from({ length: 6 }).map((_, index) => (
                <Skeleton key={index} className="h-16 w-full" />
              ))}
            </div>
          ) : error ? (
            <p className="py-6 text-center text-sm text-destructive">{error}</p>
          ) : rows.length === 0 ? (
            <EmptyState
              icon={PackageSearch}
              title="No products match"
              description="Try another search, or clear the category, brand and availability filters."
            />
          ) : (
            <ul className="space-y-1.5">
              {rows.map((product) => {
                const isOpen = expanded.includes(product.id);
                /*
                 * `product` is the collapsed summary (base SKU, image, price
                 * range, unit count); `loaded` is the full variant detail
                 * fetched the first time the row is expanded. The header below
                 * renders from the summary until the detail arrives, then from
                 * the detail exactly as before.
                 */
                const loaded = detail[product.id];
                const picked = choices[product.id] ?? {};
                const resolved = loaded ? resolveVariant(loaded, picked) : null;
                // undefined, not 0: "not loaded yet" must not read as "none left".
                const resolvedAvailable = resolved?.stockItemId ? available[resolved.stockItemId] : undefined;
                const singleVariant = loaded && loaded.axes.length === 0 ? loaded.variants[0] ?? null : null;
                /*
                 * Nothing chosen -> the product's base image. A chosen attribute
                 * value with its own image -> that image immediately, even with
                 * other axes unchosen. A complete selection naming a real variant
                 * -> that variant's effective image. All resolved through the
                 * shared catalogue selection rules, so this list, the mobile
                 * picker and the product pages cannot disagree. Before the
                 * detail loads, the summary's image (the single unit's photo, or
                 * the product photo) stands in.
                 */
                const headerImage = loaded ? pickerPreviewImage(loaded, picked, singleVariant ?? resolved) : product.imageUrl;
                const priceRangeText = (range: { min: string; max: string } | null) =>
                  range && range.min !== range.max ? `${formatMoney(range.min)} – ${formatMoney(range.max)}` : range ? formatMoney(range.min) : '';
                const headerPrice = loaded
                  ? (singleVariant ? formatMoney(singleVariant.unitPrice) : priceRangeText(loaded.priceRange))
                  : (product.singleVariantPrice ? formatMoney(product.singleVariantPrice.unitPrice) : priceRangeText(product.priceRange));
                return (
                  <li key={product.id} className="overflow-hidden rounded-xl border border-border/80 bg-card shadow-sm shadow-foreground/[0.02]">
                    <button
                      type="button"
                      onClick={() => toggleProduct(product)}
                      className="group flex min-h-16 w-full items-center gap-3 p-3 text-left transition-colors hover:bg-primary/[0.035] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      aria-expanded={isOpen}
                      aria-controls={isOpen ? `order-picker-product-${product.id}` : undefined}
                      aria-label={`${product.baseSku} options`}
                    >
                      <PickerProductImage
                        src={headerImage}
                        alt=""
                        className="size-10 rounded-md border"
                      />
                      <span className="min-w-0 flex-1">
                        {/* The base SKU is the card's identity; the product title
                            is never repeated in the picker. */}
                        <span data-testid="order-picker-product-sku" className="block break-all font-mono text-sm font-semibold">
                          {product.baseSku}
                        </span>
                        {/* The effective selling price is green. */}
                        <span data-testid="order-picker-effective-price" className="block break-words text-xs font-medium text-success">{headerPrice}</span>
                      </span>
                      <ChevronDown className={cn('size-4 shrink-0 text-muted-foreground transition-[transform,color] group-hover:text-primary', isOpen && 'rotate-180 text-primary')} />
                    </button>

                    {isOpen && loaded ? (
                      <div id={`order-picker-product-${product.id}`} className="space-y-3 border-t border-border/70 bg-muted/20 p-4 sm:p-5">
                        {singleVariant ? (
                          <div className="space-y-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="text-xs text-muted-foreground">
                                <span className="font-mono">{singleVariant.sku}</span>
                                <span className="ml-2 font-medium text-success">{formatMoney(singleVariant.unitPrice)}</span>
                                {/*
                                  Always rendered: the badge itself distinguishes
                                  "still checking" from "not enough stock", which the
                                  caller used to have to guess at.
                                */}
                                <StockHint
                                  inStore={inStore}
                                  available={available[singleVariant.stockItemId ?? '']}
                                  visible={visibleScope[singleVariant.stockItemId ?? '']}
                                  requested={(lines.find((line) => line.variantId === singleVariant.id)?.quantity ?? 0) + 1}
                                />
                              </div>
                              <Button
                                type="button"
                                size="sm"
                                // Disabled while availability is unresolved (or the
                                // variant has no stock item): addVariant refuses
                                // both, so an enabled-looking button would only
                                // toast. The scopes fetch always reports a figure
                                // per id, so "unknown" is strictly transient.
                                disabled={available[singleVariant.stockItemId ?? ''] === undefined}
                                onClick={() => addVariant(loaded, singleVariant)}
                              >
                                <Plus className="size-4" /> Add
                              </Button>
                            </div>
                            <StockScopeNote
                              sku={singleVariant.sku}
                              available={available[singleVariant.stockItemId ?? '']}
                              visible={visibleScope[singleVariant.stockItemId ?? '']}
                              requested={(lines.find((line) => line.variantId === singleVariant.id)?.quantity ?? 0) + 1}
                              inStore={inStore}
                            />
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {loaded.axes.map((axis) => (
                              <div key={axis.attributeId} className="flex flex-wrap items-center gap-1.5">
                                <span className="w-16 shrink-0 text-xs font-medium text-muted-foreground">{axis.name}</span>
                                <div className="flex flex-wrap gap-1">
                                  {axis.values.map((value) => {
                                    const isPicked = picked[axis.attributeId] === value.id;
                                    // Only a value some real variant can still combine with
                                    // what is already chosen: an impossible combination is
                                    // shown as unavailable rather than as a dead end.
                                    const reachable = reachableValuesFor(loaded, picked, axis.attributeId).has(value.id);
                                    return (
                                      <AttributeValueOption
                                        key={value.id}
                                        value={value}
                                        picked={isPicked}
                                        reachable={reachable}
                                        ariaLabel={`Choose ${axis.name}: ${value.value}`}
                                        onSelect={() =>
                                          setChoices((current) => ({
                                            ...current,
                                            [loaded.id]: {
                                              ...picked,
                                              [axis.attributeId]: value.id,
                                            },
                                          }))
                                        }
                                      />
                                    );
                                  })}
                                </div>
                              </div>
                            ))}
                            <div className="border-t pt-2">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                              {resolved ? (
                                <div className="flex items-center gap-2 text-xs">
                                  {/*
                                    The chosen variant's own photo. Without it a
                                    row of colour options all looked the same and
                                    staff had to trust the label alone.
                                  */}
                                  <PickerProductImage
                                    src={pickerPreviewImage(loaded, picked, resolved)}
                                    alt={`${resolved.sku} image`}
                                    className="size-10 rounded border"
                                    previewable
                                  />
                                  <span>
                                    <span className="font-mono text-muted-foreground">{resolved.sku}</span>
                                    <span className="ml-2 font-medium text-success">{formatMoney(resolved.unitPrice)}</span>
                                    {resolved.discountPrice ? (
                                      <span className="ml-1 text-muted-foreground line-through">{formatMoney(resolved.sellingPrice)}</span>
                                    ) : null}
                                    <StockHint
                                      inStore={inStore}
                                      available={resolvedAvailable}
                                      visible={resolved?.stockItemId ? visibleScope[resolved.stockItemId] : undefined}
                                      requested={
                                        (lines.find((line) => line.variantId === resolved.id)?.quantity ?? 0) + 1
                                      }
                                    />
                                  </span>
                                </div>
                              ) : (
                                <span className="text-xs text-muted-foreground">
                                  {Object.keys(picked).length === 0
                                    ? 'Choose an option for each attribute.'
                                    : 'That combination is not available.'}
                                </span>
                              )}
                              <Button
                                type="button"
                                size="sm"
                                // Also disabled while the resolved variant's
                                // availability is unresolved: addVariant refuses
                                // unknown figures outright (see single-variant Add).
                                disabled={!resolved || resolvedAvailable === undefined}
                                onClick={() => resolved && addVariant(loaded, resolved)}
                              >
                                <Plus className="size-4" /> Add
                              </Button>
                              </div>
                              {resolved ? (
                                <StockScopeNote
                                  sku={resolved.sku}
                                  available={resolvedAvailable}
                                  visible={resolved.stockItemId ? visibleScope[resolved.stockItemId] : undefined}
                                  requested={(lines.find((line) => line.variantId === resolved.id)?.quantity ?? 0) + 1}
                                  inStore={inStore}
                                />
                              ) : null}
                            </div>
                          </div>
                        )}
                      </div>
                    ) : isOpen ? (
                      <div id={`order-picker-product-${product.id}`} className="space-y-3 border-t border-border/70 bg-muted/20 p-4 sm:p-5">
                        {detailLoading[product.id] ? (
                          <div className="space-y-2" aria-busy="true">
                            <Skeleton className="h-4 w-1/3" />
                            <Skeleton className="h-9 w-full" />
                            <span className="sr-only">Loading product options…</span>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center justify-between gap-2" role="alert">
                            <p className="text-sm text-muted-foreground">{detailError[product.id] || 'Could not load this product’s options.'}</p>
                            <Button type="button" size="sm" variant="outline" onClick={() => ensureDetail(product)}>
                              Try again
                            </Button>
                          </div>
                        )}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {shortLineCount > 0 && !inStore ? (
          /*
           * A standing warning instead of a toast. Toasts disappear, and the
           * consequence — the entire order sitting on hold — outlives the moment
           * the item was added. It also explains why nothing can be confirmed.
           */
          <div className="mx-4 mb-2 flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-2 text-xs md:mx-6">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
            <p>
              <span className="font-medium">
                {shortLineCount} {shortLineCount === 1 ? 'line is' : 'lines are'} beyond available stock.
              </span>{' '}
              The order is saved as a Pre-order: no units are booked, and it cannot advance until the stock arrives.
            </p>
          </div>
        ) : null}

        <div className="flex shrink-0 flex-col gap-2 border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:flex-row md:items-center md:justify-between md:px-6">
          <div className="flex items-center justify-between gap-2 text-sm md:justify-start">
            <span className="font-medium">
              {lines.length} {lines.length === 1 ? 'item' : 'items'} selected
            </span>
            <span className="text-xs text-muted-foreground">{totalUnits} units</span>
          </div>
          <div className="flex items-center justify-between gap-2 md:justify-end">
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                onClick={() => setPage((current) => Math.max(1, current - 1))}
                disabled={page <= 1 || loading}
                aria-label="Previous page"
              >
                <ChevronLeft className="size-4" />
              </Button>
              <span className="text-xs tabular-nums text-muted-foreground">
                {page} / {pageCount}
              </span>
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                onClick={() => setPage((current) => Math.min(pageCount, current + 1))}
                disabled={page >= pageCount || loading}
                aria-label="Next page"
              >
                <ChevronRight className="size-4" />
              </Button>
            </div>
            <Button type="button" onClick={() => onOpenChange(false)}>
              <Check className="size-4" /> Done
            </Button>
          </div>
        </div>
        {loading ? <Loader2 className="absolute right-3 top-3 size-4 animate-spin text-muted-foreground" /> : null}
      </div>
  );
}
