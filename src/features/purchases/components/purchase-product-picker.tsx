'use client';

import * as React from 'react';
import { Check, ChevronLeft, ChevronRight, Loader2, PackageSearch, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { EmptyState } from '@/components/ui/empty-state';
import { searchPurchaseProductsAction } from '@/features/purchases/picker-actions';
import type { PurchasePickerProduct } from '@/features/purchases/picker';
import { cn } from '@/lib/utils';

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
  const [rows, setRows] = React.useState<PurchasePickerProduct[]>([]);
  const [pageCount, setPageCount] = React.useState(1);
  const [total, setTotal] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  const [selected, setSelected] = React.useState<PurchasePickerProduct[]>([]);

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

  const toggle = (product: PurchasePickerProduct) => {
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

  const confirm = () => {
    if (selected.length === 0) return;
    onConfirm(selected);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[100dvh] w-full max-w-none flex-col gap-0 rounded-none p-0 md:h-auto md:max-h-[85vh] md:max-w-3xl md:rounded-xl">
        <DialogHeader className="border-b px-4 py-3 text-left md:px-6 md:py-4">
          <DialogTitle>Add products</DialogTitle>
          <DialogDescription>
            Purchases are made per product: pick the products, then set quantities for their variants on the form.
          </DialogDescription>
        </DialogHeader>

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
                        'flex w-full items-center gap-3 rounded-lg border p-2 text-left transition-colors',
                        isSelected ? 'border-primary bg-primary/5' : 'hover:bg-accent',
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
                        <span className="block truncate text-sm font-medium">{product.title}</span>
                        <span className="block truncate text-xs text-muted-foreground">
                          <span className="font-mono">{product.baseSku}</span> · {product.categoryName}
                          {product.brandName ? ` · ${product.brandName}` : ''}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        {product.variants.length > 1 ? (
                          <Badge variant="secondary" className="text-[10px]">
                            {product.variants.length} variants
                          </Badge>
                        ) : null}
                        {alreadyOn ? (
                          <Badge variant="outline" className="text-[10px]">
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

        <DialogFooter className="flex-row items-center justify-between gap-2 border-t px-4 py-3 md:px-6">
          <div className="flex items-center gap-2 text-sm">
            <span className="font-medium">
              {selected.length} {selected.length === 1 ? 'product' : 'products'} selected
            </span>
            {total > 0 ? <span className="text-xs text-muted-foreground">{total} available</span> : null}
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
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="button" onClick={confirm} disabled={selected.length === 0}>
              {loading ? <Loader2 className="size-4 animate-spin" /> : null} Done
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
