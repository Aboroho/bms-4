import type { Metadata } from 'next';
import Link from 'next/link';
import { Search } from 'lucide-react';
import { requireUser, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EmptyState } from '@/components/ui/empty-state';
import { searchGlobalExact } from '@/features/search/application/queries/search';
import { OrderSearchCard } from '@/features/search/ui/components//order-search-card';
import { MobileProductCard } from '@/features/inventory/ui/components//inventory-table';

export const metadata: Metadata = { title: 'Search' };

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const context = await getStoreContext();
  const params = await searchParams;
  const rawQ = Array.isArray(params.q) ? params.q[0] : params.q;
  const q = (rawQ ?? '').trim();

  const canReadOrders = user.isAdministrator || user.permissions.has('orders.view');
  const canReadProducts = user.isAdministrator || user.permissions.has('inventory.view');
  const canViewProducts = user.isAdministrator || user.permissions.has('products.view');

  const storeScope = {
    storeId: context.isAllStores ? null : (context.activeStoreId || null),
    storeIds: context.stores.map((store) => store.id),
    stores: context.stores.map((store) => ({ id: store.id, name: store.name })),
    storeTotalLabel: user.isAdministrator ? 'All stores total' : 'Your stores total',
  };

  const result = q
    ? await searchGlobalExact({
        query: q,
        storeScope,
        canReadOrders,
        canReadProducts,
      })
    : null;

  const showCosts = false;
  const showInTransit = storeScope.storeId === null;
  const canAdjust = user.isAdministrator || user.permissions.has('inventory.adjust');
  const canTransfer = user.isAdministrator || user.permissions.has('transfers.create');
  const canViewMovements = user.isAdministrator || user.permissions.has('inventory.movements.view');

  const hasResults = (result?.orders.length ?? 0) > 0 || (result?.products.length ?? 0) > 0;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Search"
        description="Find orders and products by exact phone number, order ID, or SKU."
      />

      <div className="rounded-xl border bg-card p-3 sm:p-4">
        <form action="/search" method="get" className="space-y-2">
          <label htmlFor="global-search" className="text-sm font-medium text-foreground">
            Search orders and products
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input
                id="global-search"
                name="q"
                type="search"
                defaultValue={q}
                placeholder="Phone (01…), order ID (ORD…), or product SKU"
                autoFocus
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                className="pl-9"
              />
            </div>
            <Button type="submit" className="sm:w-auto">
              Search
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Exact matches only. Phone numbers are checked first, then order IDs, then product SKUs.
          </p>
        </form>
      </div>

      {!q ? (
        <EmptyState
          icon={Search}
          title="Start with an exact identifier"
          description="Enter a customer phone number, an order ID (ORD...), or a product SKU. Partial matches are not used."
        />
      ) : !canReadOrders && !canReadProducts ? (
        <EmptyState
          icon={Search}
          title="No search access"
          description="You do not have permission to view orders or inventory."
        />
      ) : !hasResults ? (
        <EmptyState
          icon={Search}
          title="No exact match found"
          description={`No ${[
            canReadOrders ? 'order' : null,
            canReadProducts ? 'product' : null,
          ].filter(Boolean).join(' or ')} matched "${q}". Check the identifier and try again.`}
        />
      ) : (
        <div className="space-y-6">
          {result && result.orders.length > 0 ? (
            <section className="space-y-3" aria-labelledby="search-orders-heading">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 id="search-orders-heading" className="text-base font-semibold text-foreground">
                    Orders
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    {result.orders.length} exact {result.orders.length === 1 ? 'match' : 'matches'}
                    {result.matchedKind === 'phone' ? ' by phone number' : result.matchedKind === 'order_code' ? ' by order ID' : ''}.
                  </p>
                </div>
                {canReadOrders ? (
                  <Button asChild variant="outline" size="sm">
                    <Link href="/orders">All orders</Link>
                  </Button>
                ) : null}
              </div>
              <div className="space-y-3">
                {result.orders.map((row) => (
                  <OrderSearchCard key={row.id} row={row} />
                ))}
              </div>
            </section>
          ) : null}

          {result && result.products.length > 0 ? (
            <section className="space-y-3" aria-labelledby="search-products-heading">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 id="search-products-heading" className="text-base font-semibold text-foreground">
                    Products
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    {result.products.length} exact {result.products.length === 1 ? 'match' : 'matches'} by SKU.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {canViewProducts ? (
                    <Button asChild variant="outline" size="sm">
                      <Link href="/products">Product catalogue</Link>
                    </Button>
                  ) : null}
                  {canReadProducts ? (
                    <Button asChild variant="outline" size="sm">
                      <Link href="/inventory">Inventory</Link>
                    </Button>
                  ) : null}
                </div>
              </div>
              <div className="grid gap-3">
                {result.products.map((row) => (
                  <MobileProductCard
                    key={row.productId}
                    row={row}
                    showCosts={showCosts}
                    showInTransit={showInTransit}
                    canAdjust={canAdjust}
                    canTransfer={canTransfer}
                    canViewMovements={canViewMovements}
                    defaultOpen={false}
                    showCatalogueLink={canViewProducts}
                  />
                ))}
              </div>
            </section>
          ) : null}
        </div>
      )}
    </div>
  );
}
