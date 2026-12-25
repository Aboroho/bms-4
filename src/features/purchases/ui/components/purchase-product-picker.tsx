'use client';

import * as React from 'react';
import { Check, ChevronLeft, ChevronRight, Loader2, PackageSearch, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { FullScreenDialog } from '@/components/shared/fullscreen-dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { EmptyState } from '@/components/ui/empty-state';
import { purchaseProductsVariantsAction, searchPurchaseProductsAction } from '@/features/purchases/server/picker.actions';
import type { PurchasePickerProduct, PurchasePickerProductSummary } from '@/features/purchases/application/queries/picker';
import { cn } from '@/lib/utils';
import { can } from '@/lib/auth/authorize';

/**
 * Purchase product picker (spec 5, "Add Products").
 *
 * Modal on desktop, full-screen sheet on mobile. It lists base products — never
 * single variants — because a purchase buys a product and then splits
 * quantities across its variants in the form. Products already on the purchase
 * stay checked and cannot be selected twice.
 */
export function PurchaseProductPicker({
  open,
  onOpenChange,
  existingProductIds,
  categories,
  brands,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  existingProductIds: string[];
  categories: Array<{ id: string; name: string }>;
  brands: Array<{ id: string; name: string }>;
  onConfirm: (products: PurchasePickerProduct[]) => void;
}) {
  const [query, setQuery] = React.useState('');
  const [debounced, setDebounced] = React.useState('');
  const [categoryId, setCategoryId] = React.useState('');
  const [brandId, setBrandId] = React.useState('');
  const [page, setPage] = React.useState(1);
  const [loading, setLoading] = React.useState(false);
  // Collapsed rows are summaries; variant detail is hydrated in one batch on confirm.
  const [rows, setRows] = React.useState<PurchasePickerProductSummary[]>([]);
  const [pageCount, setPageCount] = React.useState(1);
  const [total, setTotal] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  const [selected, setSelected] = React.useState<PurchasePickerProductSummary[]>([]);
  const [confirming, setConfirming] = React.useState(false);

  // Typing should not fire a request per keystroke.
  React.useEffect(() => {
    const handle = setTimeout(() => setDebounced(query.trim()), 220);
    return () => clearTimeout(handle);
  }, [query]);

  // Any filter change starts again at page one.
  React.useEffect(() => {
    setPage(1);
  }, [debounced, categoryId, brandId]);

  React.useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    void searchPurchaseProductsAction({ q: debounced, categoryId, brandId, page }).then((result) => {
      if (cancelled) return;
      setLoading(false);
      if (result.ok) {
        setRows(result.data.rows);
        setPageCount(result.data.pageCount);
        setTotal(result.data.total);
        return;
      }
      setError(result.error);
      setRows([]);
    });
    return () => {
      cancelled = true;
    };
  }, [open, debounced, categoryId, brandId, page]);

  // Reopening starts from a clean slate: previous picks were already applied.
  React.useEffect(() => {
    if (open) return;
    setSelected([]);
    setQuery('');
    setDebounced('');
    setCategoryId('');
    setBrandId('');
    setPage(1);
  }, [open]);

  const toggle = (product: PurchasePickerProductSummary) => {
    if (existingProductIds.includes(product.id)) {
      toast.info(`${product.title} is already on this purchase.`);
      return;
    }
    setSelected((current) =>
      current.some((candidate) => candidate.id === product.id)
        ? current.filter((candidate) => candidate.id !== product.id)
        : [...current, product],
    );
  };

  /*
   * Confirming hydrates the selected summaries into full variant detail in
   * ONE batched read (bounded server-side), instead of expanding every picked
   * product with its own request. Costs ride along only when this user may
   * see them — the server action decides and does not read `currentCost`
   * otherwise.
   */
  const confirm = async () => {
    if (selected.length === 0 || confirming) return;
    setConfirming(true);
    try {
      const result = await purchaseProductsVariantsAction(selected.map((product) => product.id));
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      onConfirm(result.data);
      onOpenChange(false);
    } finally {
      setConfirming(false);
    }
  };

  return (
    <FullScreenDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Add products"
      description="Purchases are made per product: pick the products, then set quantities for their variants on the form."
    >
      <div className="space-y-2 border-b px-4 py-3 md:px-6">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by product title or base SKU"
            className="pl-8"
            aria-label="Search products"
          />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Select value={categoryId || 'all'} onValueChange={(value) => setCategoryId(value === 'all' ? '' : value)}>
            <SelectTrigger aria-label="Filter by category">
              <SelectValue placeholder="All categories" />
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
              <SelectValue placeholder="All brands" />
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
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3 md:px-6">
        {loading ? (
          <div className="space-y-2">
            {Array.from({ length: 5 }).map((_, index) => (
              <Skeleton key={index} className="h-16 w-full" />
            ))}
          </div>
        ) : error ? (
          <p className="py-6 text-center text-sm text-destructive">{error}</p>
        ) : rows.length === 0 ? (
          <EmptyState
            icon={PackageSearch}
            title="No products match"
            description="Only active products that have a stock item can be purchased. Try a different search or filter."
          />
        ) : (
          <ul className="space-y-1.5">
            {rows.map((product) => {
              const alreadyOn = existingProductIds.includes(product.id);
              const isSelected = alreadyOn || selected.some((candidate) => candidate.id === product.id);
              return (
                <li key={product.id}>
                  <button
                    type="button"
                    onClick={() => toggle(product)}
                    aria-pressed={isSelected}
                    disabled={alreadyOn}
                    className={cn(
                      'flex min-h-16 w-full items-center gap-3 rounded-xl border p-3 text-left transition-[background-color,border-color,box-shadow] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      isSelected ? 'border-primary/40 bg-primary/[0.06] shadow-sm shadow-primary/[0.05]' : 'border-border/80 bg-card hover:border-primary/25 hover:bg-primary/[0.025]',
                      alreadyOn && 'cursor-not-allowed opacity-60',
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        'flex size-4 shrink-0 items-center justify-center rounded border',
                        isSelected ? 'border-primary bg-primary text-primary-foreground' : 'border-input',
                      )}
                    >
                      {isSelected ? <Check className="size-3" /> : null}
                    </span>
                    {product.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={product.imageUrl} alt="" className="size-11 shrink-0 rounded-md border object-cover" />
                    ) : (
                      <span className="flex size-11 shrink-0 items-center justify-center rounded-md border bg-muted text-muted-foreground">
                        <PackageSearch className="size-5" aria-hidden />
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-sm font-medium">{product.title}</span>
                      <span className="block break-words text-xs text-muted-foreground">
                        <span className="font-mono">{product.baseSku}</span> · {product.categoryName}
                        {product.brandName ? ` · ${product.brandName}` : ''}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {product.variantCount > 1 ? (
                        <Badge variant="secondary" className="text-xs">
                          {product.variantCount} variants
                        </Badge>
                      ) : null}
                      {alreadyOn ? (
                        <Badge variant="outline" className="text-xs">
                          On purchase
                        </Badge>
                      ) : null}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:px-6">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-medium">
            {selected.length} {selected.length === 1 ? 'product' : 'products'} selected
          </span>
          {total > 0 ? <span className="text-xs text-muted-foreground">{total} available</span> : null}
        </div>
        <div className="flex w-full flex-wrap items-center justify-between gap-2 md:w-auto md:justify-end">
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
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" onClick={() => void confirm()} disabled={selected.length === 0 || confirming}>
            {confirming ? <Loader2 className="size-4 animate-spin" /> : null} Done
          </Button>
        </div>
      </div>
    </FullScreenDialog>
  );
}
