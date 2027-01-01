'use client';

import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { MobileProductCard } from '@/features/inventory/ui/components/mobile-product-card';
import type { GlobalSearchAccess, GlobalSearchResult } from '@/features/search/application/queries/search';
import { OrderSearchCard } from './order-search-card';

/**
 * Exact-match result sections shared by the /search page and the topbar
 * search dialog/sheet. Rendered from the same server-derived access flags
 * on both surfaces, so what a user may see (and which catalogue/inventory
 * shortcuts are offered) cannot diverge between them.
 */
export function SearchResults({
  result,
  access,
}: {
  result: GlobalSearchResult;
  access: GlobalSearchAccess;
}) {
  return (
    <div className="space-y-6">
      {result.orders.length > 0 ? (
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
            {access.canReadOrders ? (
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

      {result.products.length > 0 ? (
        <section className="space-y-3" aria-labelledby="search-products-heading">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 id="search-products-heading" className="text-base font-semibold text-foreground">
                Products
              </h2>
              <p className="text-sm text-muted-foreground">
                {result.products.length} {result.products.length === 1 ? 'match' : 'matches'}
                {result.matchedKind === 'sku' ? ' by SKU.' : result.matchedKind === 'product' ? ' by name or SKU fragment.' : '.'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {access.canViewProducts ? (
                <Button asChild variant="outline" size="sm">
                  <Link href="/products">Product catalogue</Link>
                </Button>
              ) : null}
              {access.canReadProducts ? (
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
                showCosts={false}
                showInTransit={access.showInTransit}
                canAdjust={access.canAdjust}
                canTransfer={access.canTransfer}
                canViewMovements={access.canViewMovements}
                defaultOpen={false}
                showCatalogueLink={access.canViewProducts}
              />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
