import type { Metadata } from 'next';
import Link from 'next/link';
import { Plus } from 'lucide-react';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { Pagination } from '@/components/shared/pagination';
import { FiltersBar, filterInputClass, filterWidthClass } from '@/components/shared/filters-bar';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Package } from 'lucide-react';
import { listProducts } from '@/features/catalogue/queries';
import { formatMoney } from '@/lib/money';
import { getCatalogueOptions } from '@/features/catalogue/queries';

export const metadata: Metadata = { title: 'Products' };

const PAGE_SIZE = 20;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function ProductsPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requirePermission('products.view');
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const page = Math.max(1, Number(first('page') || 1));
  const filters = {
    q: first('q'),
    status: (first('status') || 'ALL') as 'ALL' | 'ACTIVE' | 'INACTIVE' | 'ARCHIVED',
    type: (first('type') || 'ALL') as 'ALL' | 'REGULAR' | 'VARIANT',
    categoryId: first('category') || undefined,
    brandId: first('brand') || undefined,
    page,
    pageSize: PAGE_SIZE,
  };
  const context = await getStoreContext();
  const [{ rows, total }, options] = await Promise.all([
    listProducts({ ...filters, storeId: context.isAllStores ? null : context.activeStoreId }),
    getCatalogueOptions(),
  ]);
  const showCosts = user.isAdministrator || user.permissions.has('costs.view');
  const hasFilters = Boolean(
    filters.q ||
      (filters.status && filters.status !== 'ALL') ||
      (filters.type && filters.type !== 'ALL') ||
      filters.categoryId ||
      filters.brandId,
  );

  const makeHref = (nextPage: number) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries({ q: filters.q, status: filters.status, type: filters.type, category: filters.categoryId, brand: filters.brandId })) {
      if (value && value !== 'ALL') search.set(key as string, String(value));
    }
    search.set('page', String(nextPage));
    return `/products?${search.toString()}`;
  };

  const columns: Column<(typeof rows)[number]>[] = [
    {
      key: 'product',
      header: 'Product',
      cell: (row) => (
        <div className="flex min-w-0 items-center gap-2.5">
          {row.primaryImage ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={row.primaryImage} alt="" className="size-9 shrink-0 rounded-md border object-cover" />
          ) : (
            <span className="flex size-9 shrink-0 items-center justify-center rounded-md border bg-muted text-muted-foreground">
              <Package className="size-4" aria-hidden />
            </span>
          )}
          <div className="min-w-0">
            <p className="truncate font-medium">{row.title}</p>
            <p className="font-mono text-xs text-muted-foreground">{row.baseSku}</p>
          </div>
        </div>
      ),
    },
    { key: 'type', header: 'Type', cell: (row) => <Badge variant="outline">{row.productType === 'REGULAR' ? 'Regular' : `Variant · ${row.variantCount}`}</Badge> },
    { key: 'category', header: 'Category', cell: (row) => <span className="text-sm">{row.categoryName}</span>, hideOnMobile: true },
    { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
    { key: 'stock', header: 'Stock', align: 'right', cell: (row) => <span className="tabular-nums">{row.stockOnHand}</span>, hideOnMobile: true },
    { key: 'price', header: 'Price', align: 'right', cell: (row) => <span className="tabular-nums">{formatMoney(row.sellingPrice)}</span> },
    ...(showCosts
      ? [{ key: 'cost', header: 'Cost', align: 'right' as const, cell: (row: (typeof rows)[number]) => <span className="tabular-nums">{formatMoney(row.purchaseCost)}</span>, hideOnMobile: true }]
      : []),
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Products"
        description="Regular products hold one stock item; variant products hold one per combination."
        breadcrumbs={[{ label: 'Catalog' }, { label: 'Products' }]}
        actions={
          user.permissions.has('products.create') || user.isAdministrator ? (
            <Button asChild>
              <Link href="/products/new">
                <Plus className="size-4" /> Add product
              </Link>
            </Button>
          ) : undefined
        }
      />
      <FiltersBar
        actions={
          <Button asChild variant="ghost" size="sm">
            <Link href="/products">Reset</Link>
          </Button>
        }
      >
        <form method="get" action="/products" className="flex flex-1 flex-wrap items-end gap-2">
          <div className="space-y-1">
            <label htmlFor="q" className="text-xs font-medium text-muted-foreground">
              Search
            </label>
            <input id="q" name="q" defaultValue={filters.q} placeholder="Title or SKU" className={`${filterInputClass()} ${filterWidthClass(200)}`} />
          </div>
          <div className="space-y-1">
            <label htmlFor="status" className="text-xs font-medium text-muted-foreground">
              Status
            </label>
            <select id="status" name="status" defaultValue={filters.status} className={filterInputClass()}>
              <option value="ALL">All</option>
              <option value="ACTIVE">Active</option>
              <option value="INACTIVE">Inactive</option>
              <option value="ARCHIVED">Archived</option>
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="type" className="text-xs font-medium text-muted-foreground">
              Type
            </label>
            <select id="type" name="type" defaultValue={filters.type} className={filterInputClass()}>
              <option value="ALL">All</option>
              <option value="REGULAR">Regular</option>
              <option value="VARIANT">Variant</option>
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="category" className="text-xs font-medium text-muted-foreground">
              Category
            </label>
            <select id="category" name="category" defaultValue={filters.categoryId ?? ''} className={filterInputClass()}>
              <option value="">All categories</option>
              {options.categories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </select>
          </div>
          <Button type="submit" size="sm" variant="secondary">
            Apply
          </Button>
        </form>
      </FiltersBar>

      <DataTable
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.id}
        getRowHref={(row) => `/products/${row.id}`}
        emptyTitle={hasFilters ? 'No products match this view' : 'No products yet'}
        emptyDescription={
          hasFilters
            ? 'Nothing matches that search and those filters. Clear them to see the whole catalogue.'
            : 'Add your first product to start selling.'
        }
        emptyClearHref={hasFilters ? '/products' : null}
        emptyIcon={Package}
        emptyAction={
          user.permissions.has('products.create') || user.isAdministrator ? (
            <Button asChild size="sm">
              <Link href="/products/new">Add product</Link>
            </Button>
          ) : undefined
        }
        footer={<Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={makeHref} />}
      />
      {!user.permissions.has('costs.view') && !user.isAdministrator ? (
        <p className="text-xs text-muted-foreground">Cost and valuation columns are hidden because your role lacks the costs.view permission.</p>
      ) : null}
    </div>
  );
}
