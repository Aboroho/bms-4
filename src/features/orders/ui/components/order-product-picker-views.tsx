'use client';

import { AlertTriangle, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronsDownUp, ChevronsUpDown, Loader2, Minus, PackageSearch, Plus, Search, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { EmptyState } from '@/components/ui/empty-state';
import type { PickerProduct } from '@/features/orders/application/queries/picker';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/utils';
import { LOW_STOCK } from '@/features/orders/ui/hooks/use-order-product-picker';
import type { OrderProductPickerApi } from '@/features/orders/ui/hooks/use-order-product-picker';

  export function renderMobileProductCard(api: OrderProductPickerApi, product: PickerProduct) {
  const {
    inStore,
    detail,
    choices,
    setChoices,
    available,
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
            <p className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">Price</p>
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
                    <p className="mb-1 break-words text-[11px] font-semibold text-muted-foreground">{attribute.name}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {values.map((value) => {
                        if (!isSelectable) {
                          return (
                            <span key={value.id} className="max-w-full rounded-full border bg-muted/40 px-2 py-1 text-[11px] leading-tight break-words">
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
                              'inline-flex min-h-9 max-w-full items-center gap-1 rounded-full border px-2 py-1 text-[11px] leading-tight font-medium break-words transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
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
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-1 text-[11px]">
                <span className="max-w-full break-all font-mono text-muted-foreground">SKU {resolved.sku}</span>
                <StockHint
                  inStore={inStore}
                  available={resolved.stockItemId ? available[resolved.stockItemId] : undefined}
                  requested={(lines.find((line) => line.variantId === resolved.id)?.quantity ?? 0) + 1}
                  className="ml-0 max-w-full whitespace-normal break-words"
                />
              </div>
            ) : (
              <p className="min-h-8 text-[11px] leading-snug text-muted-foreground">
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
    choices,
    setChoices,
    available,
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
                  <div key={line.variantId} className="flex items-center gap-2 rounded-xl border border-border/80 bg-background p-2">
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
                        <span className="font-mono text-[10px] text-muted-foreground">{line.sku}</span>
                        {line.chips.map((chip) => (
                          <Badge key={chip} variant="secondary" className="text-[10px]">
                            {chip}
                          </Badge>
                        ))}
                        {/*
                          Only once the figure has arrived AND it falls short.
                          An unanswered availability call used to paint every
                          selected line as a pre-order.
                        */}
                        {available[line.stockItemId] !== undefined && available[line.stockItemId] < line.quantity ? (
                          <Badge variant="info" className="text-[10px]">
                            Pre-order, short by {line.quantity - Math.max(available[line.stockItemId] ?? 0, 0)}
                          </Badge>
                        ) : null}
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="outline"
                        onClick={() => setQuantity(line.variantId, line.quantity - 1)}
                        aria-label={`Decrease ${line.sku}`}
                      >
                        <Minus className="size-3" />
                      </Button>
                      <span className="w-8 text-center text-xs tabular-nums">{line.quantity}</span>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="outline"
                        onClick={() => setQuantity(line.variantId, line.quantity + 1)}
                        aria-label={`Increase ${line.sku}`}
                      >
                        <Plus className="size-3" />
                      </Button>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        className="text-muted-foreground hover:text-destructive"
                        onClick={() => setQuantity(line.variantId, 0)}
                        aria-label={`Remove ${line.sku}`}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  </div>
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
                const product$ = detail[product.id] ?? product;
                const picked = choices[product.id] ?? {};
                const resolved = resolveVariant(product$, picked);
                // undefined, not 0: "not loaded yet" must not read as "none left".
                const resolvedAvailable = resolved?.stockItemId ? available[resolved.stockItemId] : undefined;
                const singleVariant = product$.axes.length === 0 ? product$.variants[0] : null;
                return (
                  <li key={product.id} className="overflow-hidden rounded-xl border border-border/80 bg-card shadow-sm shadow-foreground/[0.02]">
                    <button
                      type="button"
                      onClick={() => toggleProduct(product$)}
                      className="group flex min-h-16 w-full items-center gap-3 p-3 text-left transition-colors hover:bg-primary/[0.035] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      aria-expanded={isOpen}
                      aria-controls={isOpen ? `order-picker-product-${product.id}` : undefined}
                    >
                      {product.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img loading="lazy" decoding="async" src={product.imageUrl} alt="" className="size-10 shrink-0 rounded-md border object-cover" />
                      ) : (
                        <span className="flex size-10 shrink-0 items-center justify-center rounded-md border bg-muted text-muted-foreground">
                          <PackageSearch className="size-4" aria-hidden />
                        </span>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block break-words text-sm font-medium">{product.title}</span>
                        <span className="block break-words text-xs text-muted-foreground">
                          <span className="font-mono">{product.baseSku}</span>
                          {product.priceRange && product.priceRange.min !== product.priceRange.max
                            ? ` · ${formatMoney(product.priceRange.min)} – ${formatMoney(product.priceRange.max)}`
                            : product.priceRange
                              ? ` · ${formatMoney(product.priceRange.min)}`
                              : ''}
                        </span>
                      </span>
                      <ChevronDown className={cn('size-4 shrink-0 text-muted-foreground transition-[transform,color] group-hover:text-primary', isOpen && 'rotate-180 text-primary')} />
                    </button>

                    {isOpen ? (
                      <div id={`order-picker-product-${product.id}`} className="space-y-3 border-t border-border/70 bg-muted/20 p-4 sm:p-5">
                        {singleVariant ? (
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="text-xs text-muted-foreground">
                              <span className="font-mono">{singleVariant.sku}</span>
                              <span className="ml-2 font-medium text-foreground">{formatMoney(singleVariant.unitPrice)}</span>
                              {/*
                                Always rendered: the badge itself distinguishes
                                "still checking" from "not enough stock", which the
                                caller used to have to guess at.
                              */}
                              <StockHint
                                inStore={inStore}
                                available={available[singleVariant.stockItemId ?? '']}
                                requested={(lines.find((line) => line.variantId === singleVariant.id)?.quantity ?? 0) + 1}
                              />
                            </div>
                            <Button type="button" size="sm" onClick={() => addVariant(product$, singleVariant)}>
                              <Plus className="size-4" /> Add
                            </Button>
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {product$.axes.map((axis) => (
                              <div key={axis.attributeId} className="flex flex-wrap items-center gap-1.5">
                                <span className="w-16 shrink-0 text-xs font-medium text-muted-foreground">{axis.name}</span>
                                <div className="flex flex-wrap gap-1">
                                  {axis.values.map((value) => {
                                    const isPicked = picked[axis.attributeId] === value.id;
                                    // A value is only enabled if some active variant carries it.
                                    const reachable = product$.variants.some((variant) => variant.attributeValueIds.includes(value.id));
                                    // Colour swatch: the photo of a variant that
                                    // carries this value, so "Black" looks black.
                                    const swatch = product$.variants.find(
                                      (variant) => variant.attributeValueIds.includes(value.id) && variant.imageUrl,
                                    )?.imageUrl;
                                    return (
                                      <button
                                        key={value.id}
                                        type="button"
                                        disabled={!reachable}
                                        onClick={() =>
                                          setChoices((current) => ({
                                            ...current,
                                            [product$.id]: {
                                              ...picked,
                                              [axis.attributeId]: value.id,
                                            },
                                          }))
                                        }
                                        className={cn(
                                          'inline-flex min-h-9 items-center gap-1 rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                                          isPicked ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:border-primary/35 hover:bg-primary/[0.04]',
                                          !reachable && 'cursor-not-allowed opacity-40',
                                        )}
                                      >
                                        {swatch ? (
                                          // eslint-disable-next-line @next/next/no-img-element
                                          <img loading="lazy" decoding="async" src={swatch} alt="" className="size-4 rounded-full border object-cover" />
                                        ) : null}
                                        {value.value}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            ))}
                            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
                              {resolved ? (
                                <div className="flex items-center gap-2 text-xs">
                                  {/*
                                    The chosen variant's own photo. Without it a
                                    row of colour options all looked the same and
                                    staff had to trust the label alone.
                                  */}
                                  {resolved.imageUrl || product$.imageUrl ? (
                                    // eslint-disable-next-line @next/next/no-img-element
                                    <img loading="lazy" decoding="async"
                                      src={resolved.imageUrl ?? product$.imageUrl ?? ''}
                                      alt=""
                                      className="size-10 shrink-0 rounded border object-cover"
                                    />
                                  ) : (
                                    <span className="flex size-10 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                                      <PackageSearch className="size-4" aria-hidden />
                                    </span>
                                  )}
                                  <span>
                                    <span className="font-mono text-muted-foreground">{resolved.sku}</span>
                                    <span className="ml-2 font-medium">{formatMoney(resolved.unitPrice)}</span>
                                    {resolved.discountPrice ? (
                                      <span className="ml-1 text-muted-foreground line-through">{formatMoney(resolved.sellingPrice)}</span>
                                    ) : null}
                                    <StockHint
                                      inStore={inStore}
                                      available={resolvedAvailable}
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
                                disabled={!resolved}
                                onClick={() => resolved && addVariant(product$, resolved)}
                              >
                                <Plus className="size-4" /> Add
                              </Button>
                            </div>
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
                        <span className="break-all font-mono text-[10px] text-muted-foreground">{line.sku}</span>
                        {line.chips.map((chip) => <Badge key={chip} variant="secondary" className="max-w-full whitespace-normal break-words text-[10px]">{chip}</Badge>)}
                        {available[line.stockItemId] !== undefined && available[line.stockItemId] < line.quantity ? (
                          <Badge variant="info" className="text-[10px]">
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

export function StockHint({
  available,
  inStore,
  requested = 1,
  className,
}: {
  available: number | undefined;
  inStore: boolean;
  requested?: number;
  className?: string;
}) {
  const badgeClassName = cn('ml-2 text-[10px]', className);
  if (available === undefined) {
    return (
      <Badge variant="muted" className={badgeClassName}>
        Checking…
      </Badge>
    );
  }
  const shortBy = requested - available;
  if (shortBy > 0) {
    if (inStore) {
      return (
        <Badge variant="destructive" className={badgeClassName}>
          {available <= 0 ? 'Out of stock' : `Only ${available} available`}
        </Badge>
      );
    }
    return (
      <Badge variant="info" className={badgeClassName}>
        {available <= 0 ? `Pre-order, short by ${requested}` : `Pre-order, short by ${shortBy}`}
      </Badge>
    );
  }
  if (available <= LOW_STOCK) {
    return (
      <Badge variant="warning" className={badgeClassName}>
        Low ({available})
      </Badge>
    );
  }
  return (
    <Badge variant="success" className={badgeClassName}>
      In stock ({available})
    </Badge>
  );
}

