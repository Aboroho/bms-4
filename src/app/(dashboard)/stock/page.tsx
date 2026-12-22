import type { Metadata } from 'next';
import Link from 'next/link';

import { PageHeader } from '@/components/shared/page-header';
import { ResponsiveFilters, FilterField } from '@/components/shared/responsive-filters';
import { filterInputClass } from '@/components/shared/filters-bar';
import { Pagination } from '@/components/shared/pagination';
import { Button } from '@/components/ui/button';
import { getInventoryFilterOptions } from '@/features/catalogue/server';
import { getStockVisibilityPage, STOCK_PAGE_SIZE } from '@/features/stock/server';
import { StockProductList } from '@/features/stock/ui/components/stock-product-list';
import { requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Stock' };

/**
 * Read-only stock visibility (`inventory.stock.view`).
 *
 * Deliberately separate from /inventory: no adjustments, no transfers, no cost
 * and no ledger. Every quantity is `order scope (visible scope)`.
 */
export default async function StockPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('inventory.stock.view');
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const q = first('q');
  const categoryId = first('categoryId');
  const brandId = first('brandId');
  const page = Math.max(1, Number(first('page') || 1));

  const [{ categories, brands }, stock] = await Promise.all([
    getInventoryFilterOptions(),
    getStockVisibilityPage(user, { q, categoryId, brandId, page, pageSize: STOCK_PAGE_SIZE }),
  ]);

  const activeFilterCount = [q, categoryId, brandId].filter(Boolean).length;
  const makeHref = (nextPage: number) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries({ q, categoryId, brandId })) if (value) search.set(key, value);
    search.set('page', String(nextPage));
    return `/stock?${search.toString()}`;
  };

  const scopeLine =
    stock.scopeLabels.order.length === 0 && stock.scopeLabels.stockView.length === 0
      ? 'No stores are assigned to this account yet.'
      : [
          stock.scopeLabels.order.length > 0 ? `Order scope: ${stock.scopeLabels.order.join(', ')}` : 'Order scope: none',
          stock.scopeLabels.stockView.length > 0
            ? `Stock visibility: ${stock.scopeLabels.stockView.join(', ')}`
            : 'Stock visibility: none',
        ].join(' · ');

  return (
    <div className="space-y-4">
      <PageHeader
        title="Stock"
        description="Read-only stock across the stores you are assigned to. No adjustments, transfers or costs live on this page."
        breadcrumbs={[{ label: 'Catalog' }, { label: 'Stock' }]}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href="/inventory">Inventory management</Link>
          </Button>
        }
      />

      <div className="rounded-xl border bg-card px-3 py-2.5 text-xs text-muted-foreground">
        <p className="font-medium text-foreground">Every figure reads “order scope (visible scope)”.</p>
        <p className="mt-0.5">
          Order scope sums the stores you may create orders from. Visible scope adds the stores you may view stock in — a store in both
          lists is only counted once. In Air is business-wide and identical in both.
        </p>
        <p className="mt-1 break-words">{scopeLine}</p>
      </div>

      <ResponsiveFilters
        defaultHeight={0.66}
        action="/stock"
        activeCount={activeFilterCount}
        clearHref="/stock"
        title="Filter stock"
        description="Narrow the product list by name, category or brand."
        search={
          <form method="get" action="/stock" className="flex w-full items-center gap-2">
            {categoryId ? <input type="hidden" name="categoryId" value={categoryId} /> : null}
            {brandId ? <input type="hidden" name="brandId" value={brandId} /> : null}
            <div className="relative min-w-0 flex-1">
              <label htmlFor="stock-q" className="sr-only">
                Search stock
              </label>
              <input
                id="stock-q"
                name="q"
                defaultValue={q}
                placeholder="Product or SKU"
                className={`${filterInputClass()} w-full`}
              />
            </div>
            <Button type="submit" size="sm" variant="secondary" className="shrink-0">
              Search
            </Button>
          </form>
        }
      >
        {q ? <input type="hidden" name="q" value={q} /> : null}
        <FilterField label="Category">
          <select
            id="categoryId"
            name="categoryId"
            defaultValue={categoryId}
            className={`${filterInputClass()} w-full`}
          >
            <option value="">All categories</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </FilterField>
        <FilterField label="Brand">
          <select id="brandId" name="brandId" defaultValue={brandId} className={`${filterInputClass()} w-full`}>
            <option value="">All brands</option>
            {brands.map((brand) => (
              <option key={brand.id} value={brand.id}>
                {brand.name}
              </option>
            ))}
          </select>
        </FilterField>
      </ResponsiveFilters>

      <StockProductList rows={stock.rows} />

      <Pagination page={stock.page} pageSize={STOCK_PAGE_SIZE} total={stock.total} makeHref={makeHref} />
    </div>
  );
}
