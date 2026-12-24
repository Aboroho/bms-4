import type { Metadata } from 'next';
import Link from 'next/link';
import { Plus } from 'lucide-react';

import { PageHeader } from '@/components/shared/page-header';
import { MobileCreateFab } from '@/components/shared/mobile-create-fab';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { Pagination } from '@/components/shared/pagination';
import { ResponsiveFilters, FilterField } from '@/components/shared/responsive-filters';
import { filterInputClass } from '@/components/shared/filters-bar';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Package } from 'lucide-react';
import { listProducts } from '@/features/catalogue/server';
import { formatMoney } from '@/lib/money';
import { getCatalogueOptions } from '@/features/catalogue/server';
import { ProductRowActions } from '@/features/catalogue/ui/components/product-row-actions';
import { ProductTransferToolbar } from '@/features/catalogue/ui/components/product-transfer-toolbar';
import { ProductDraftResume } from '@/features/catalogue/ui/components/product-draft-resume';
import { ProductSelectionProvider, ProductSelectionCheckbox } from '@/features/catalogue/ui/components/product-selection';
import { can, requirePermission } from '@/lib/auth/authorize';
import { getStoreContext } from '@/lib/auth/session';
import { cn } from '@/lib/utils';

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
  const showCosts = user.isSuperAdmin || can(user, 'costs.view');
  // Row management actions follow the existing permission rules.
  const canCreate = user.isSuperAdmin || can(user, 'products.create');
  const canArchive = user.isSuperAdmin || can(user, 'products.archive');
  const canRestore = user.isSuperAdmin || can(user, 'products.restore');
  // Import and export are their own permissions, never implied by creating.
  const canExport = user.isSuperAdmin || can(user, 'products.export');
  const canImport = user.isSuperAdmin || can(user, 'products.import');
  const rowActions = (row: (typeof rows)[number]) => (
    <ProductRowActions
      productId={row.id}
      title={row.title}
      status={row.status}
      userId={user.id}
      canCreate={canCreate}
      canArchive={canArchive}
      canRestore={canRestore}
    />
  );
  const hasFilters = Boolean(
    filters.q ||
      (filters.status && filters.status !== 'ALL') ||
      (filters.type && filters.type !== 'ALL') ||
      filters.categoryId ||
      filters.brandId,
  );
  const activeFilterCount = [
    filters.status && filters.status !== 'ALL' ? filters.status : '',
    filters.type && filters.type !== 'ALL' ? filters.type : '',
    filters.categoryId ?? '',
    filters.brandId ?? '',
  ].filter(Boolean).length;

  const makeHref = (nextPage: number) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries({ q: filters.q, status: filters.status, type: filters.type, category: filters.categoryId, brand: filters.brandId })) {
      if (value && value !== 'ALL') search.set(key as string, String(value));
    }
    search.set('page', String(nextPage));
    return `/products?${search.toString()}`;
  };

  const columns: Column<(typeof rows)[number]>[] = [
    ...(canExport
      ? [
          {
            key: 'select',
            header: '',
            interactive: true,
            hideOnMobile: true,
            cell: (row: (typeof rows)[number]) => <ProductSelectionCheckbox productId={row.id} title={row.title} />,
          },
        ]
      : []),
    {
      key: 'product',
      header: 'Product',
      // Interactive: the cell owns its link, so the shell must not wrap it.
      interactive: true,
      cell: (row) => (
        <div className="flex min-w-0 items-center gap-2.5">
          {row.primaryImage ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img loading="lazy" decoding="async" src={row.primaryImage} alt="" className={cn('size-9 shrink-0 rounded-md border object-cover', row.status === 'INACTIVE' && 'opacity-50')} />
          ) : (
            <span className="flex size-9 shrink-0 items-center justify-center rounded-md border bg-muted text-muted-foreground">
              <Package className="size-4" aria-hidden />
            </span>
          )}
          <div className="min-w-0">
            <Link href={`/products/${row.id}`} className={cn('block truncate font-medium hover:underline', row.status !== 'ACTIVE' && 'text-muted-foreground')}>
              {row.title}
            </Link>
            <p className="font-mono text-xs text-muted-foreground">{row.baseSku}</p>
          </div>
        </div>
      ),
    },
    { key: 'type', header: 'Type', cell: (row) => <Badge variant="outline">{row.productType === 'REGULAR' ? 'Regular' : `Variant · ${row.variantCount}`}</Badge> },
    { key: 'category', header: 'Category', cell: (row) => <span className="text-sm">{row.categoryName}</span>, hideOnMobile: true, hideInCompact: true },
    {
      key: 'status',
      header: 'Status',
      cell: (row) => (
        <span className="flex items-center gap-1.5">
          <StatusBadge status={row.status} />
          {row.status === 'INACTIVE' ? <span className="text-xs text-muted-foreground">only listed here</span> : null}
        </span>
      ),
    },
    { key: 'available', header: 'Available', align: 'right', cell: (row) => <span className="tabular-nums">{row.availableStock}</span>, hideOnMobile: true },
    { key: 'price', header: 'Price', align: 'right', cell: (row) => <span className="tabular-nums">{formatMoney(row.sellingPrice)}</span> },
    ...(showCosts
      ? [{ key: 'cost', header: 'Cost from', align: 'right' as const, cell: (row: (typeof rows)[number]) => <span className="tabular-nums">{row.cost ? formatMoney(row.cost) : '—'}</span>, hideOnMobile: true, hideInCompact: true }]
      : []),
    {
      key: 'actions',
      header: '',
      align: 'right',
      interactive: true,
      cell: (row) => <div className="flex justify-end">{rowActions(row)}</div>,
    },
  ];

  return (
    <ProductSelectionProvider enabled={canExport}>
      <div className="space-y-4">
        <PageHeader
          title="Products"
          description="Regular products hold one stock item; variant products hold one per combination."
          breadcrumbs={[{ label: 'Catalog' }, { label: 'Products' }]}
          actions={
            canCreate || canImport || canExport ? (
              <div className="flex flex-wrap items-center gap-2">
                <ProductTransferToolbar
                  canExport={canExport}
                  canImport={canImport}
                  canCreate={canCreate}
                  totalMatching={total}
                  filters={{
                    q: filters.q || undefined,
                    status: filters.status,
                    productType: filters.type,
                    categoryId: filters.categoryId,
                    brandId: filters.brandId,
                  }}
                />
                {canCreate ? (
                  <Button asChild className="hidden md:inline-flex">
                    <Link href="/products/new">
                      <Plus className="size-4" /> Add product
                    </Link>
                  </Button>
                ) : null}
              </div>
            ) : undefined
          }
        />
        <ProductDraftResume userId={user.id} canCreate={canCreate} />
        <ResponsiveFilters defaultHeight={0.68}
          action="/products"
          activeCount={activeFilterCount}
          clearHref="/products"
          title="Filter products"
          description="Narrow the catalogue by status, type, category, or brand."
          search={
            <form method="get" action="/products" className="flex w-full items-center gap-2">
              {filters.status && filters.status !== 'ALL' ? <input type="hidden" name="status" value={filters.status} /> : null}
              {filters.type && filters.type !== 'ALL' ? <input type="hidden" name="type" value={filters.type} /> : null}
              {filters.categoryId ? <input type="hidden" name="category" value={filters.categoryId} /> : null}
              {filters.brandId ? <input type="hidden" name="brand" value={filters.brandId} /> : null}
              <div className="relative min-w-0 flex-1">
                <label htmlFor="q" className="sr-only">Search products</label>
                <input id="q" name="q" defaultValue={filters.q} placeholder="Search by title or SKU…" className={`${filterInputClass()} w-full pl-3`} />
              </div>
              <Button type="submit" size="sm" variant="secondary" className="shrink-0">Search</Button>
            </form>
          }
        >
          {filters.q ? <input type="hidden" name="q" value={filters.q} /> : null}
          <FilterField label="Status">
            <select id="status" name="status" defaultValue={filters.status} className={`${filterInputClass()} w-full`}>
              <option value="ALL">All statuses</option>
              <option value="ACTIVE">Active</option>
              <option value="INACTIVE">Inactive</option>
              <option value="ARCHIVED">Archived</option>
            </select>
          </FilterField>
          <FilterField label="Type">
            <select id="type" name="type" defaultValue={filters.type} className={`${filterInputClass()} w-full`}>
              <option value="ALL">All types</option>
              <option value="REGULAR">Regular</option>
              <option value="VARIANT">Variant</option>
            </select>
          </FilterField>
          <FilterField label="Category">
            <select id="category" name="category" defaultValue={filters.categoryId ?? ''} className={`${filterInputClass()} w-full`}>
              <option value="">All categories</option>
              {options.categories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </select>
          </FilterField>
          <FilterField label="Brand">
            <select id="brand" name="brand" defaultValue={filters.brandId ?? ''} className={`${filterInputClass()} w-full`}>
              <option value="">All brands</option>
              {options.brands.map((brand) => (
                <option key={brand.id} value={brand.id}>
                  {brand.name}
                </option>
              ))}
            </select>
          </FilterField>
        </ResponsiveFilters>

        <DataTable
          columns={columns}
          rows={rows}
          compact
          compactLabel={(row) => row.title}
          getRowKey={(row) => row.id}
          getRowHref={(row) => `/products/${row.id}`}
          mobileCard={(row) => (
            <div className="flex items-start gap-3">
              {canExport ? (
                <div className="pt-1">
                  <ProductSelectionCheckbox productId={row.id} title={row.title} />
                </div>
              ) : null}
              {row.primaryImage ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img loading="lazy" decoding="async" src={row.primaryImage} alt="" className={cn('size-12 shrink-0 rounded-lg border object-cover', row.status === 'INACTIVE' && 'opacity-50')} />
              ) : (
                <span className="flex size-12 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground">
                  <Package className="size-5" aria-hidden />
                </span>
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <Link href={`/products/${row.id}`} className={cn('block truncate font-medium leading-tight hover:underline', row.status !== 'ACTIVE' && 'text-muted-foreground')}>
                      {row.title}
                    </Link>
                    <p className="mt-0.5 font-mono text-xs text-muted-foreground">{row.baseSku}</p>
                  </div>
                  <p className="shrink-0 text-sm font-semibold tabular-nums">{formatMoney(row.sellingPrice)}</p>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <StatusBadge status={row.status} />
                  <Badge variant="outline">{row.productType === 'REGULAR' ? 'Regular' : `Variant · ${row.variantCount}`}</Badge>
                  {row.status === 'INACTIVE' ? <span className="text-xs text-muted-foreground">only listed here</span> : null}
                  <span className="ml-auto flex items-center gap-1">
                    <span className="text-xs tabular-nums text-muted-foreground">Available {row.availableStock}</span>
                    {rowActions(row)}
                  </span>
                </div>
              </div>
            </div>
          )}
          emptyTitle={hasFilters ? 'No products match this view' : 'No products yet'}
          emptyDescription={
            hasFilters
              ? 'Nothing matches that search and those filters. Clear them to see the whole catalogue.'
              : 'Add your first product to start selling.'
          }
          emptyClearHref={hasFilters ? '/products' : null}
          emptyIcon={Package}
          emptyAction={
            canCreate ? (
              <Button asChild size="sm">
                <Link href="/products/new">Add product</Link>
              </Button>
            ) : undefined
          }
          footer={<Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={makeHref} />}
        />
        {!can(user, 'costs.view') && !user.isSuperAdmin ? (
          <p className="text-xs text-muted-foreground">Cost and valuation columns are hidden because your role lacks the costs.view permission.</p>
        ) : null}
        <MobileCreateFab
          label="Create product"
          items={canCreate ? [{ href: '/products/new', label: 'Add product' }] : []}
        />
      </div>
    </ProductSelectionProvider>
  );
}
