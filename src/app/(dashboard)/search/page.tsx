import type { Metadata } from 'next';
import { Search } from 'lucide-react';

import { PageHeader } from '@/components/shared/page-header';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EmptyState } from '@/components/ui/empty-state';
import { searchForUser } from '@/features/search/server';
import { SearchResults } from '@/features/search/ui/components/search-results';
import { requireUser, getStoreContext } from '@/lib/auth/session';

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

  // Same server-side derivation the topbar search dialog uses: permissions
  // and store scope resolve identically on the page and in the dialog.
  const outcome = q ? await searchForUser({ user, context, query: q }) : null;
  const result = outcome?.kind === 'ok' ? outcome.result : null;
  const access = outcome?.kind === 'ok' ? outcome.access : null;

  const hasResults = (result?.orders.length ?? 0) > 0 || (result?.products.length ?? 0) > 0;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Search"
        description="Find an order from the customer's phone number or the order number, and a product by its SKU or name. Exact identifiers are matched first; a product name can also be searched partially."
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
                placeholder="Phone, order number, SKU or product name"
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
            Phone numbers are matched first, then order numbers, then product SKUs, then product names.
          </p>
        </form>
      </div>

      {!q ? (
        <EmptyState
          icon={Search}
          title="Nothing searched yet"
          description="Enter a phone number, order number, product SKU or product name."
        />
      ) : outcome?.kind === 'forbidden' ? (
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
            access?.canReadOrders ? 'order' : null,
            access?.canReadProducts ? 'product' : null,
          ].filter(Boolean).join(' or ')} matched "${q}". Check the spelling and try again.`}
        />
      ) : result && access ? (
        <SearchResults result={result} access={access} />
      ) : null}
    </div>
  );
}
