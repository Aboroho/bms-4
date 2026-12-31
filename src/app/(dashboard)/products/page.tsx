import type { Metadata } from 'next';
import Link from 'next/link';
import { Package, Plus } from 'lucide-react';

import { PageHeader } from '@/components/shared/page-header';
import { MobileCreateFab } from '@/components/shared/mobile-create-fab';
import { Pagination } from '@/components/shared/pagination';
import { ResponsiveFilters, FilterField } from '@/components/shared/responsive-filters';
import { filterInputClass } from '@/components/shared/filters-bar';
import { Button } from '@/components/ui/button';
import { getCatalogueOptions, listProductGrid } from '@/features/catalogue/server';
import { PRODUCT_STATUS_TABS, type ProductStatusTab } from '@/features/catalogue/shared';
import { ProductGrid, ProductStatusTabs } from '@/features/catalogue/ui/components/product-grid-list';
import { ProductTransferToolbar } from '@/features/catalogue/ui/components/product-transfer-toolbar';
import { ProductDraftResume } from '@/features/catalogue/ui/components/product-draft-resume';
import { ProductSelectionProvider } from '@/features/catalogue/ui/components/product-selection';
import { can, canAny, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Products' };

const PAGE_SIZE = 24;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * The Product List — an ecommerce-style product grid.
 *
 * The table is gone. Products are cards: primary image, title, base SKU,
 * effective price or variant price range, and two actions (View Product, Add
 * to Cart). Above them sit three separate status tabs — Active, Inactive and
 * Archived — with the Active tab as the default.
 *
 * Everything that worked before still works, inside the selected tab: search,
 * the category and brand filters, pagination, and product import/export. The
 * tab is part of the URL (`status=`), so a filtered, paginated view of the
 * Inactive tab is a link someone can share, and switching tabs keeps the
 * search and filters that are already applied.
 */
export default async function ProductsPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requirePermission('products.view');
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const page = Math.max(1, Number(first('page') || 1));

  // Active is the default tab. An unknown or absent status lands on it rather
  // than silently showing a different status than the tabs claim.
  const statusParam = first('status').toUpperCase();
  const status: ProductStatusTab = PRODUCT_STATUS_TABS.some((tab) => tab.id === statusParam)
    ? (statusParam as ProductStatusTab)
    : 'ACTIVE';

  const filters = {
    q: first('q'),
    status,
    type: (first('type') || 'ALL') as 'ALL' | 'REGULAR' | 'VARIANT',
    categoryId: first('category') || undefined,
    brandId: first('brand') || undefined,
    page,
    pageSize: PAGE_SIZE,
  };

  const [{ rows, total, counts }, options] = await Promise.all([listProductGrid(filters), getCatalogueOptions()]);

  // Existing permission rules, unchanged.
  const canCreate = user.isSuperAdmin || can(user, 'products.create');
  // The edit-form gate, identical to the product detail page and the edit route:
  // any of the four partial-edit permissions opens the form.
  const canEdit = user.isSuperAdmin || canAny(user, 'products.content.edit', 'products.pricing.edit', 'products.media.manage', 'products.stock_policy.manage');
  const canArchive = user.isSuperAdmin || can(user, 'products.archive');
  const canRestore = user.isSuperAdmin || can(user, 'products.restore');
  const canExport = user.isSuperAdmin || can(user, 'products.export');
  const canImport = user.isSuperAdmin || can(user, 'products.import');

  const hasFilters = Boolean(
    filters.q || (filters.type && filters.type !== 'ALL') || filters.categoryId || filters.brandId,
  );
  // The status tab is navigation, not a filter, so it is not counted here.
  const activeFilterCount = [
    filters.type && filters.type !== 'ALL' ? filters.type : '',
    filters.categoryId ?? '',
    filters.brandId ?? '',
  ].filter(Boolean).length;

  /** Builds a /products href, preserving whatever is already applied. */
  const hrefWith = (changes: Record<string, string | null>) => {
    const search = new URLSearchParams();
    const merged: Record<string, string | null | undefined> = {
      q: filters.q || null,
      status: filters.status,
      type: filters.type !== 'ALL' ? filters.type : null,
      category: filters.categoryId ?? null,
      brand: filters.brandId ?? null,
      ...changes,
    };
    for (const [key, value] of Object.entries(merged)) {
      if (value && value !== 'ALL') search.set(key, String(value));
    }
    const query = search.toString();
    return query ? `/products?${query}` : '/products';
  };

  // Switching a tab keeps the search and filters but returns to page 1, since
  // the new tab has its own result set.
  // Built here, in the Server Component, and passed down as plain data: the
  // tab strip is a Client Component and cannot receive a function prop. Each
  // href keeps every other current filter and resets only the page.
  const tabHrefs: Record<ProductStatusTab, string> = {
    ACTIVE: hrefWith({ status: 'ACTIVE', page: null }),
    INACTIVE: hrefWith({ status: 'INACTIVE', page: null }),
    ARCHIVED: hrefWith({ status: 'ARCHIVED', page: null }),
  };
  const makeHref = (nextPage: number) => hrefWith({ page: String(nextPage) });

  const statusLabel = PRODUCT_STATUS_TABS.find((tab) => tab.id === status)?.label ?? 'Active';

  return (
    <ProductSelectionProvider enabled={canExport}>
      <div className="space-y-4">
        <PageHeader
          title="Products"
          description="Browse the catalogue as product cards. Regular products hold one stock item; variant products hold one per combination."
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

        {/* Three separate status tabs. Search, filters and pagination below all
            operate inside whichever tab is selected. */}
        <ProductStatusTabs active={status} counts={counts} hrefs={tabHrefs} />

        <ResponsiveFilters
          defaultHeight={0.66}
          action="/products"
          activeCount={activeFilterCount}
          clearHref={hrefWith({ q: null, type: null, category: null, brand: null, page: null })}
          title="Filter products"
          description="Narrow this list by name, SKU, type, category or brand."
          search={
            <form method="get" action="/products" className="flex w-full items-center gap-2">
              {/* Every applied filter, and the current tab, survives a search. */}
              <input type="hidden" name="status" value={filters.status} />
              {filters.type && filters.type !== 'ALL' ? <input type="hidden" name="type" value={filters.type} /> : null}
              {filters.categoryId ? <input type="hidden" name="category" value={filters.categoryId} /> : null}
              {filters.brandId ? <input type="hidden" name="brand" value={filters.brandId} /> : null}
              <div className="relative min-w-0 flex-1">
                <label htmlFor="q" className="sr-only">
                  Search products
                </label>
                <input
                  id="q"
                  name="q"
                  defaultValue={filters.q}
                  placeholder="Search by title or SKU…"
                  className={`${filterInputClass()} w-full pl-3`}
                />
              </div>
              <Button type="submit" size="sm" variant="secondary" className="shrink-0">
                Search
              </Button>
            </form>
          }
        >
          <input type="hidden" name="status" value={filters.status} />
          {filters.q ? <input type="hidden" name="q" value={filters.q} /> : null}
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

        <p className="text-xs text-muted-foreground">
          {total === 0
            ? `No ${statusLabel.toLowerCase()} products`
            : `${total} ${statusLabel.toLowerCase()} product${total === 1 ? '' : 's'}`}
          {hasFilters ? ' match the current search and filters.' : '.'}
        </p>

        <ProductGrid
          rows={rows}
          userId={user.id}
          canCreate={canCreate}
          canEdit={canEdit}
          canArchive={canArchive}
          canRestore={canRestore}
          emptyTitle={
            hasFilters
              ? `No ${statusLabel.toLowerCase()} products match this view`
              : status === 'ACTIVE'
                ? 'No active products yet'
                : status === 'INACTIVE'
                  ? 'No inactive products'
                  : 'No archived products'
          }
          emptyDescription={
            hasFilters
              ? 'Nothing in this status tab matches that search and those filters. Clear them, or check another tab.'
              : status === 'ACTIVE'
                ? 'Add your first product to start selling.'
                : status === 'INACTIVE'
                  ? 'Products you deactivate appear here. They stay out of orders, stock views and the public catalogue until you activate them again.'
                  : 'Products you archive appear here. Archiving keeps all history and can be undone with Restore.'
          }
          emptyAction={
            hasFilters ? (
              <Button asChild size="sm" variant="outline">
                <Link href={hrefWith({ q: null, type: null, category: null, brand: null, page: null })}>Clear filters</Link>
              </Button>
            ) : canCreate && status === 'ACTIVE' ? (
              <Button asChild size="sm">
                <Link href="/products/new">
                  <Package className="size-4" /> Add product
                </Link>
              </Button>
            ) : undefined
          }
        />

        <Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={makeHref} />

        <MobileCreateFab label="Create product" items={canCreate ? [{ href: '/products/new', label: 'Add product' }] : []} />
      </div>
    </ProductSelectionProvider>
  );
}
