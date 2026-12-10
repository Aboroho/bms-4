'use client';

import * as React from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Loader2,
  Minus,
  PackageSearch,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { EmptyState } from '@/components/ui/empty-state';
import { orderPickerAvailabilityAction, orderProductDetailAction, searchOrderProductsAction } from '@/features/orders/picker-actions';
import type { PickerProduct, PickerVariant } from '@/features/orders/picker';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/utils';

export type PickedOrderLine = {
  /** Variant id is the identity: adding the same variant merges quantities. */
  variantId: string;
  stockItemId: string;
  sku: string;
  productTitle: string;
  variantLabel: string | null;
  imageUrl: string | null;
  chips: string[];
  unitPrice: string;
  listPrice: string;
  quantity: number;
  /** Line-level adjustment; unit price itself is never edited. */
  discountType?: 'FIXED' | 'PERCENT' | null;
  discountValue?: string | null;
};

const LOW_STOCK = 5;

/**
 * Order product picker (spec 7.4 C).
 *
 * Modal on desktop, full-screen on mobile. Staff pick a base product, choose one
 * value per attribute, and the combination resolves to exactly one variant with
 * its price and store availability. Online orders may exceed availability (the
 * line becomes a pre-order); in-store orders cannot, because stock is deducted
 * on save.
 */
export function OrderProductPicker({
  open,
  onOpenChange,
  storeId,
  channel,
  lines,
  onLinesChange,
  categories,
  brands,
  onProductsLoaded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  storeId: string | null;
  channel: 'FACEBOOK' | 'IN_STORE' | 'OTHER';
  lines: PickedOrderLine[];
  onLinesChange: (lines: PickedOrderLine[]) => void;
  categories: Array<{ id: string; name: string }>;
  brands: Array<{ id: string; name: string }>;
  /** Lets the form cache resolved variants so reopened pickers keep working. */
  onProductsLoaded?: (products: PickerProduct[]) => void;
}) {
  const inStore = channel === 'IN_STORE';

  const [query, setQuery] = React.useState('');
  const [debounced, setDebounced] = React.useState('');
  const [categoryId, setCategoryId] = React.useState('');
  const [brandId, setBrandId] = React.useState('');
  const [availability, setAvailability] = React.useState('');
  const [page, setPage] = React.useState(1);
  const [loading, setLoading] = React.useState(false);
  const [rows, setRows] = React.useState<PickerProduct[]>([]);
  const [pageCount, setPageCount] = React.useState(1);
  const [error, setError] = React.useState<string | null>(null);

  const [expanded, setExpanded] = React.useState<string[]>([]);
  const [detail, setDetail] = React.useState<Record<string, PickerProduct>>({});
  const [choices, setChoices] = React.useState<Record<string, Record<string, string>>>({});
  const [available, setAvailable] = React.useState<Record<string, number>>({});
  const [panelOpen, setPanelOpen] = React.useState(true);

  React.useEffect(() => {
    const handle = setTimeout(() => setDebounced(query.trim()), 220);
    return () => clearTimeout(handle);
  }, [query]);

  React.useEffect(() => {
    setPage(1);
  }, [debounced, categoryId, brandId, availability, storeId]);

  React.useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    void searchOrderProductsAction({
      q: debounced,
      categoryId,
      brandId,
      availability,
      storeId,
      page,
    }).then((result) => {
      if (cancelled) return;
      setLoading(false);
      if (result.ok) {
        setRows(result.data.rows);
        setPageCount(result.data.pageCount);
        onProductsLoaded?.(result.data.rows);
        return;
      }
      setError(result.error);
      setRows([]);
    });
    return () => {
      cancelled = true;
    };
  }, [open, debounced, categoryId, brandId, availability, storeId, page, onProductsLoaded]);

  // Selected lines decide which stock items need availability figures.
  React.useEffect(() => {
    if (!open) return;
    const ids = lines.map((line) => line.stockItemId);
    if (ids.length === 0) return;
    void orderPickerAvailabilityAction({ stockItemIds: ids, storeId }).then((result) => {
      if (result.ok) setAvailable((current) => ({ ...current, ...result.data }));
    });
  }, [open, lines, storeId]);

  // Reopening clears transient UI but keeps the caller's selection intact.
  React.useEffect(() => {
    if (open) return;
    setQuery('');
    setDebounced('');
    setCategoryId('');
    setBrandId('');
    setAvailability('');
    setPage(1);
    setExpanded([]);
  }, [open]);

  const ensureDetail = async (product: PickerProduct) => {
    if (detail[product.id]) return detail[product.id];
    // List rows already carry axes and variants; keep them so expansion is instant.
    setDetail((current) => ({
      ...current,
      [product.id]: current[product.id] ?? product,
    }));
    const ids = product.variants.map((variant) => variant.stockItemId).filter((id): id is string => Boolean(id));
    if (ids.length > 0) {
      void orderPickerAvailabilityAction({ stockItemIds: ids, storeId }).then((result) => {
        if (result.ok) setAvailable((current) => ({ ...current, ...result.data }));
      });
    }
    void orderProductDetailAction(product.id).then((result) => {
      if (result.ok && result.data) setDetail((current) => ({ ...current, [product.id]: result.data! }));
    });
    return product;
  };

  const toggleProduct = (product: PickerProduct) => {
    setExpanded((current) => (current.includes(product.id) ? current.filter((id) => id !== product.id) : [...current, product.id]));
    void ensureDetail(product);
  };

  /** Resolves the variant matching every chosen chip, or null for a partial pick. */
  const resolveVariant = (product: PickerProduct, picked: Record<string, string>): PickerVariant | null => {
    const values = product.axes.map((axis) => picked[axis.attributeId]);
    if (values.some((value) => !value)) return null;
    return (
      product.variants.find(
        (variant) =>
          variant.attributeValueIds.length === values.length && values.every((value) => variant.attributeValueIds.includes(value)),
      ) ?? null
    );
  };

  /**
   * Out of stock is selectable.
   *
   * Staff must be able to take an order for something that is due back — that
   * is what a pre-order is. The line is added with a warning toast and the
   * shortfall is visible in the selected panel and on the form, which is where
   * the order becomes a Pre-order. (In-store sales are the one exception: the
   * goods are handed over at the counter, so the line stays but is flagged.)
   */
  const addVariant = (product: PickerProduct, variant: PickerVariant) => {
    if (!variant.stockItemId) {
      toast.error(`${variant.sku} has no stock item and cannot be ordered.`);
      return;
    }
    const onHand = available[variant.stockItemId] ?? 0;
    /*
     * Counter stock cannot go negative, so an in-store sale of something that is
     * not on the shelf is refused rather than quietly oversold.
     */
    if (inStore && onHand <= 0) {
      toast.error(`${variant.sku} is out of stock at this store, so it cannot be sold in-store.`);
      return;
    }
    const existing = lines.find((line) => line.variantId === variant.id);
    const nextQuantity = (existing?.quantity ?? 0) + 1;
    if (inStore && nextQuantity > onHand) {
      toast.error(`Only ${onHand} of ${variant.sku} in stock at this store.`);
      return;
    }
    if (nextQuantity > onHand) {
      // Online: allowed, but the whole order sits on hold until the units land.
      // Say so once per line rather than once per click.
      if (!existing) {
        toast.warning(
          `${variant.sku} is out of stock — the whole order will wait on hold until ${nextQuantity > 1 ? 'these units arrive' : 'this unit arrives'}.`,
        );
      }
    }
    if (existing) {
      onLinesChange(lines.map((line) => (line.variantId === variant.id ? { ...line, quantity: nextQuantity } : line)));
      return;
    }
    onLinesChange([
      ...lines,
      {
        variantId: variant.id,
        stockItemId: variant.stockItemId,
        sku: variant.sku,
        productTitle: product.title,
        variantLabel: variant.label === 'Default' ? null : variant.label,
        imageUrl: variant.imageUrl ?? product.imageUrl,
        chips: product.axes
          .map((axis) => axis.values.find((value) => value.id === choices[product.id]?.[axis.attributeId])?.value)
          .filter((value): value is string => Boolean(value)),
        unitPrice: variant.unitPrice,
        listPrice: variant.sellingPrice,
        quantity: 1,
      },
    ]);
  };

  const setQuantity = (variantId: string, quantity: number) => {
    if (quantity <= 0) {
      onLinesChange(lines.filter((line) => line.variantId !== variantId));
      return;
    }
    onLinesChange(lines.map((line) => (line.variantId === variantId ? { ...line, quantity } : line)));
  };

  const totalUnits = lines.reduce((total, line) => total + line.quantity, 0);
  // Lines that exceed what is on the shelf at this store.
  const shortLineCount = lines.filter((line) => line.quantity > (available[line.stockItemId] ?? 0)).length;

  /*
   * Phone: a drawer rising from the bottom, which is where a thumb already is and
   * where the on-screen keyboard leaves a usable viewport. Desktop keeps the large
   * centred dialog, which suits the two-pane product/variant layout.
   */
  const title = 'Add products';
  const description = inStore
    ? 'In-store orders deduct stock at the counter. Anything short of the shelf quantity is flagged for you.'
    : 'Choose a product, pick one value per attribute, then add the exact variant. Out-of-stock lines are taken as pre-orders.';

  const body =
    (
      /*
       * The shell provides the frame; this fills it and must not grow past it, or
       * the pinned selection strip and the scrolling list below fight over height
       * on a phone.
       */
      <div className="flex min-h-0 flex-1 flex-col">
        {/* Selected items stay pinned here so reopening the picker shows them. */}
        <div className="border-b bg-muted/20">
          <button
            type="button"
            onClick={() => setPanelOpen((value) => !value)}
            className="flex w-full items-center justify-between px-4 py-2 text-sm md:px-6"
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
            <div className="max-h-44 space-y-1 overflow-y-auto px-4 pb-3 md:px-6">
              {lines.length === 0 ? (
                <p className="text-xs text-muted-foreground">Nothing selected yet.</p>
              ) : (
                lines.map((line) => (
                  <div key={line.variantId} className="flex items-center gap-2 rounded-md border bg-background p-1.5">
                    {line.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={line.imageUrl} alt="" className="size-9 shrink-0 rounded border object-cover" />
                    ) : (
                      <span className="flex size-9 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                        <PackageSearch className="size-4" aria-hidden />
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium">{line.productTitle}</p>
                      <p className="flex flex-wrap items-center gap-1">
                        <span className="font-mono text-[10px] text-muted-foreground">{line.sku}</span>
                        {line.chips.map((chip) => (
                          <Badge key={chip} variant="secondary" className="text-[10px]">
                            {chip}
                          </Badge>
                        ))}
                        {(available[line.stockItemId] ?? 0) < line.quantity ? (
                          <Badge variant="info" className="text-[10px]">
                            Pre-order +{line.quantity - Math.max(available[line.stockItemId] ?? 0, 0)}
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
          <div className="grid grid-cols-3 gap-2">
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
                const resolvedAvailable = resolved?.stockItemId ? (available[resolved.stockItemId] ?? 0) : 0;
                const singleVariant = product$.axes.length === 0 ? product$.variants[0] : null;
                return (
                  <li key={product.id} className="rounded-lg border">
                    <button
                      type="button"
                      onClick={() => toggleProduct(product$)}
                      className="flex w-full items-center gap-3 p-2 text-left"
                      aria-expanded={isOpen}
                    >
                      {product.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={product.imageUrl} alt="" className="size-10 shrink-0 rounded-md border object-cover" />
                      ) : (
                        <span className="flex size-10 shrink-0 items-center justify-center rounded-md border bg-muted text-muted-foreground">
                          <PackageSearch className="size-4" aria-hidden />
                        </span>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{product.title}</span>
                        <span className="block truncate text-xs text-muted-foreground">
                          <span className="font-mono">{product.baseSku}</span>
                          {product.priceRange && product.priceRange.min !== product.priceRange.max
                            ? ` · ${formatMoney(product.priceRange.min)} – ${formatMoney(product.priceRange.max)}`
                            : product.priceRange
                              ? ` · ${formatMoney(product.priceRange.min)}`
                              : ''}
                        </span>
                      </span>
                      <ChevronDown className={cn('size-4 shrink-0 text-muted-foreground transition-transform', isOpen && 'rotate-180')} />
                    </button>

                    {isOpen ? (
                      <div className="space-y-3 border-t p-3">
                        {singleVariant ? (
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="text-xs text-muted-foreground">
                              <span className="font-mono">{singleVariant.sku}</span>
                              <span className="ml-2 font-medium text-foreground">{formatMoney(singleVariant.unitPrice)}</span>
                              {available[singleVariant.stockItemId ?? ''] !== undefined ? (
                                <StockHint inStore={inStore} available={available[singleVariant.stockItemId ?? ''] ?? 0} />
                              ) : null}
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
                                          'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs transition-colors',
                                          isPicked ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-accent',
                                          !reachable && 'cursor-not-allowed opacity-40',
                                        )}
                                      >
                                        {swatch ? (
                                          // eslint-disable-next-line @next/next/no-img-element
                                          <img src={swatch} alt="" className="size-4 rounded-full border object-cover" />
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
                                    <img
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
                                    <StockHint inStore={inStore} available={resolvedAvailable} />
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
              The order will be saved on hold as a pre-order and cannot be confirmed until the units arrive.
            </p>
          </div>
        ) : null}

        <div className="flex flex-row items-center justify-between gap-2 border-t px-4 py-3 md:px-6">
          <div className="flex items-center gap-2 text-sm">
            <span className="font-medium">
              {lines.length} {lines.length === 1 ? 'item' : 'items'} selected
            </span>
            <span className="text-xs text-muted-foreground">{totalUnits} units</span>
          </div>
          <div className="flex items-center gap-2">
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

  /*
   * One dialog, two sizes.
   *
   * On a phone the picker takes the whole screen: the product grid, the search
   * box and the sticky footer all need room to breathe, and a half-height panel
   * left the customer scrolling a three-centimetre strip of catalogue. On a
   * desktop it stays a large centred dialog, because a full-bleed overlay on a
   * 27-inch monitor puts the controls a head-turn away from the basket.
   *
   * The mobile classes deliberately reset the dialog primitive's centring
   * transform and max-height: a dialog pinned to the viewport's corners needs
   * neither, and animating a 100dvh panel by scaling it would round the corners
   * mid-transition.
   */
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          'flex flex-col gap-0 p-0',
          // Phone: the full viewport, no border radius, no transform.
          'top-0 left-0 h-[100dvh] max-h-[100dvh] w-screen max-w-none translate-x-0 translate-y-0 rounded-none border-0',
          // Desktop: back to the centred large dialog.
          'sm:top-[50%] sm:left-[50%] sm:h-[88vh] sm:max-h-[88vh] sm:w-full sm:max-w-5xl sm:translate-x-[-50%] sm:translate-y-[-50%] sm:rounded-xl sm:border',
        )}
      >
        <DialogHeader className="shrink-0 border-b px-4 py-3 text-left sm:px-6">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="text-xs">{description}</DialogDescription>
        </DialogHeader>
        {body}
      </DialogContent>
    </Dialog>
  );
}

function StockHint({ available, inStore }: { available: number; inStore: boolean }) {
  if (available <= 0) {
    return inStore ? (
      <Badge variant="destructive" className="ml-2 text-[10px]">
        Out of stock
      </Badge>
    ) : (
      <Badge variant="info" className="ml-2 text-[10px]">
        Pre-order
      </Badge>
    );
  }
  if (available <= LOW_STOCK) {
    return (
      <Badge variant="warning" className="ml-2 text-[10px]">
        Low ({available})
      </Badge>
    );
  }
  return (
    <Badge variant="success" className="ml-2 text-[10px]">
      In stock ({available})
    </Badge>
  );
}
