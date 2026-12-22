import type { Metadata } from 'next';
import Link from 'next/link';
import { Boxes, ChevronDown, Package } from 'lucide-react';

import { PageHeader } from '@/components/shared/page-header';
import { MobileCreateFab } from '@/components/shared/mobile-create-fab';
import { ResponsiveFilters, FilterField } from '@/components/shared/responsive-filters';
import { filterInputClass } from '@/components/shared/filters-bar';
import { Pagination } from '@/components/shared/pagination';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InventoryTable } from '@/features/inventory/ui/components//inventory-table';
import { getInventoryFilterOptions } from '@/features/catalogue/server';
import { getInventoryOverview } from '@/features/inventory/server';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/utils';
import { can, requirePermission } from '@/lib/auth/authorize';
import { assignedStoreIds } from '@/lib/auth/session';
import { getStoreContext } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'Inventory' };

const PAGE_SIZE = 30;

/** Quick filters for the stock-status column (policy §5.1). */
const QUICK_FILTERS = [
  { value: 'ALL', label: 'All' },
  { value: 'LOW', label: 'Low stock' },
  { value: 'OUT', label: 'Out of stock' },
  { value: 'NORMAL', label: 'Healthy' },
  { value: 'NEGATIVE', label: 'Negative stock' },
] as const;

export default async function InventoryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('inventory.view');
  const context = await getStoreContext();
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const q = first('q');
  const tab = (first('tab') || 'ALL') as (typeof QUICK_FILTERS)[number]['value'];
  const filterStatus = first('stockStatus');
  const categoryId = first('categoryId');
  const brandId = first('brandId');
  const storeId = first('store');
  const page = Math.max(1, Number(first('page') || 1));

  // Administrators may select the consolidated view. Other staff are always
  // scoped to one permitted store, even if a URL is edited to request "all".
  const requestedStoreId = storeId && storeId !== 'all' ? storeId : null;
  const requestedStoreIsVisible = requestedStoreId && context.stores.some((store) => store.id === requestedStoreId);
  const scopedStoreId = requestedStoreIsVisible
    ? requestedStoreId
    : context.isAllStores
      ? null
      : context.activeStoreId || null;
  const storeFilterValue = scopedStoreId ?? 'all';
  // Keep every store the user is authorized to see in the variant breakdown,
  // even when the headline totals are filtered to one store. This exposes
  // zeros consistently without revealing stores outside the user's access.
  const inventoryStores = context.stores;
  const showCosts = user.isSuperAdmin || can(user, 'costs.view');
  const canAdjust = user.isSuperAdmin || can(user, 'inventory.adjust');
  const canTransfer = user.isSuperAdmin || can(user, 'transfers.create');
  const canViewMovements = user.isSuperAdmin || can(user, 'inventory.movements.view');

  const stockStatus = tab === 'ALL' ? filterStatus || 'ALL' : tab;

  // Independent reads: filter options and inventory overview do not depend on each other.
  const [{ categories, brands }, { rows, total, summary }] = await Promise.all([
    getInventoryFilterOptions(),
    getInventoryOverview({
      storeId: scopedStoreId,
      stores: inventoryStores.map(({ id, name }) => ({ id, name })),
      storeTotalLabel: user.isSuperAdmin ? 'Business-wide total' : 'Visible-store total',
      q,
      categoryId,
      brandId,
      stockStatus,
      page,
      pageSize: PAGE_SIZE,
      includeValue: showCosts,
    }),
  ]);

  const visibleRows = rows;

  const makeHref = (nextPage: number) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries({ q, tab, stockStatus: filterStatus, categoryId, brandId, store: storeFilterValue })) {
      if (value && value !== 'ALL' && value !== 'all') search.set(key, value);
    }
    search.set('page', String(nextPage));
    return `/inventory?${search.toString()}`;
  };

  const storeName = scopedStoreId ? (context.stores.find((store) => store.id === scopedStoreId)?.name ?? 'Store') : 'All stores';
  const activeFilterCount = [tab !== 'ALL' ? tab : '', categoryId, brandId, filterStatus && filterStatus !== 'ALL' ? filterStatus : '', storeFilterValue !== 'all' && context.isAllStores ? storeFilterValue : ''].filter(Boolean).length;

  const summaryCards: Array<{ label: string; value: number; hint?: string }> = [
    { label: 'On-hand units', value: summary.onHand },
    { label: 'Booked units', value: summary.booked },
    { label: 'Available units', value: summary.available },
    { label: 'Low-stock variants', value: summary.lowStockVariants },
    { label: 'Out-of-stock variants', value: summary.outOfStockVariants },
    { label: 'Damaged', value: summary.damaged },
    { label: 'In air', value: summary.inAir },
  ];
  if (showCosts) {
    summaryCards.push({
      label: 'Inventory value',
      value: summary.inventoryValue,
      hint: 'Variant cost × units held by the business (On hand, Damaged, Incoming and Outgoing transit).',
    });
  }

  const renderSummaryCard = (card: { label: string; value: number | string; hint?: string }, keyPrefix: string) => (
    <div key={`${keyPrefix}-${card.label}`} className="min-w-0 rounded-xl border bg-card p-3" title={card.hint}>
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{card.label}</p>
      {/*
        Eight summary cards share one row from lg up, so a long money value
        (৳1,234,567.00) is wider than its own card. It used to push the whole
        document sideways instead of wrapping inside the card.
      */}
      <p className="mt-1 break-words text-lg font-semibold tabular-nums sm:text-xl">
        {card.label === 'Inventory value' ? formatMoney(card.value) : card.value}
      </p>
    </div>
  );

  return (
    <div className="space-y-4">
      <PageHeader
        title="Inventory"
        description={`${scopedStoreId ? storeName : 'All stores'} — Available is what you can sell. On hand also counts units already reserved for orders; damaged and in-transit stock is never sellable.`}
        breadcrumbs={[{ label: 'Catalog' }, { label: 'Inventory' }]}
        actions={
          <>
            <Button asChild variant="outline" size="sm">
              <Link href="/inventory/adjustments">Adjustments</Link>
            </Button>
            {canAdjust ? (
              <Button asChild size="sm" className="hidden md:inline-flex">
                <Link href="/inventory/adjustments#new-adjustment">Adjust Inventory</Link>
              </Button>
            ) : null}
            {canTransfer ? (
              <Button asChild variant="outline" size="sm" className="hidden md:inline-flex">
                <Link href="/transfers/new">Create Transfer</Link>
              </Button>
            ) : null}
          </>
        }
      />

      {/* Four figures answer "what can I sell?"; the rest are one tap away on a phone. */}
      <div className="grid grid-cols-2 gap-2 sm:hidden">
        {summaryCards.slice(0, 4).map((card) => renderSummaryCard(card, 'mobile'))}
      </div>
      <details className="rounded-xl border bg-card sm:hidden">
        <summary className="flex min-h-11 cursor-pointer items-center justify-between px-3 py-2 text-sm font-medium">
          More stock figures
          <ChevronDown className="size-4 text-muted-foreground" aria-hidden />
        </summary>
        <div className="grid grid-cols-2 gap-2 border-t p-2">
          {summaryCards.slice(4).map((card) => renderSummaryCard(card, 'mobile-extra'))}
        </div>
      </details>
      <div className="hidden gap-2 sm:grid sm:grid-cols-4 lg:grid-cols-8">
        {summaryCards.map((card) => renderSummaryCard(card, 'desktop'))}
      </div>
      <div className="scrollbar-thin -mx-1 hidden gap-1 overflow-x-auto px-1 pb-1 md:flex">
        {QUICK_FILTERS.map((filter) => {
          const active = tab === filter.value;
          const search = new URLSearchParams();
          for (const [key, value] of Object.entries({ q, stockStatus: filterStatus, categoryId, brandId, store: storeFilterValue })) {
            if (value && value !== 'ALL' && value !== 'all') search.set(key, value);
          }
          if (filter.value !== 'ALL') search.set('tab', filter.value);
          return (
            <Button key={filter.value} asChild size="sm" variant={active ? 'default' : 'ghost'}>
              <Link href={`/inventory?${search.toString()}`} aria-current={active ? 'page' : undefined}>{filter.label}</Link>
            </Button>
          );
        })}
      </div>

      <ResponsiveFilters defaultHeight={0.68}
        action="/inventory"
        activeCount={activeFilterCount}
        clearHref="/inventory"
        title="Filter inventory"
        description="Narrow inventory by store, category, brand, or stock status."
        search={
          <form method="get" action="/inventory" className="flex w-full items-center gap-2">
            {tab !== 'ALL' ? <input type="hidden" name="tab" value={tab} /> : null}
            {storeFilterValue !== 'all' ? <input type="hidden" name="store" value={storeFilterValue} /> : null}
            {categoryId ? <input type="hidden" name="categoryId" value={categoryId} /> : null}
            {brandId ? <input type="hidden" name="brandId" value={brandId} /> : null}
            {filterStatus && filterStatus !== 'ALL' ? <input type="hidden" name="stockStatus" value={filterStatus} /> : null}
            <div className="relative min-w-0 flex-1">
              <label htmlFor="q" className="sr-only">Search inventory</label>
              <input id="q" name="q" defaultValue={q} placeholder="Product or SKU" className={`${filterInputClass()} w-full`} />
            </div>
            <Button type="submit" size="sm" variant="secondary" className="shrink-0">Search</Button>
          </form>
        }
      >
        {q ? <input type="hidden" name="q" value={q} /> : null}
        <FilterField label="Quick stock view">
          <select id="tab" name="tab" defaultValue={tab} className={`${filterInputClass()} w-full`}>
            {QUICK_FILTERS.map((filter) => <option key={filter.value} value={filter.value}>{filter.label}</option>)}
          </select>
        </FilterField>
        <FilterField label="Store">
          <select id="store" name="store" defaultValue={storeFilterValue} className={`${filterInputClass()} w-full`}>
            {context.isAllStores ? <option value="all">All stores</option> : null}
            {context.stores
              .filter((store) => user.isSuperAdmin || assignedStoreIds(user).includes(store.id))
              .map((store) => (
                <option key={store.id} value={store.id}>{store.name}</option>
              ))}
          </select>
        </FilterField>
        <FilterField label="Category">
          <select id="categoryId" name="categoryId" defaultValue={categoryId} className={`${filterInputClass()} w-full`}>
            <option value="">All categories</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>{category.name}</option>
            ))}
          </select>
        </FilterField>
        <FilterField label="Brand">
          <select id="brandId" name="brandId" defaultValue={brandId} className={`${filterInputClass()} w-full`}>
            <option value="">All brands</option>
            {brands.map((brand) => (
              <option key={brand.id} value={brand.id}>{brand.name}</option>
            ))}
          </select>
        </FilterField>
        <FilterField label="Stock status">
          <select id="stockStatus" name="stockStatus" defaultValue={filterStatus || 'ALL'} className={`${filterInputClass()} w-full`}>
            <option value="ALL">All statuses</option>
            <option value="NORMAL">Available</option>
            <option value="LOW">Low</option>
            <option value="OUT">Out of stock</option>
            <option value="NEGATIVE">Negative</option>
          </select>
        </FilterField>
      </ResponsiveFilters>

      {visibleRows.length === 0 ? (
        <EmptyState
          icon={Boxes}
          title={total === 0 ? 'No inventory items' : 'Nothing matches these filters'}
          description={
            total === 0
              ? 'Active products appear here with zero stock and update as purchases, transfers and adjustments are recorded.'
              : 'Try a different store, category or stock status.'
          }
          action={
            total === 0 ? (
              <Button asChild size="sm" variant="outline">
                <Link href="/purchases/new">Record a purchase</Link>
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <InventoryTable
            rows={visibleRows}
            showCosts={showCosts}
            showInTransit={!scopedStoreId}
            canAdjust={canAdjust}
            canTransfer={canTransfer}
            canViewMovements={canViewMovements}
          />
          <Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={makeHref} />
        </>
      )}

      <p className={cn('text-xs text-muted-foreground')}>
        <Package className="mr-1 inline size-3" />
        Low stock means the Available balance is above zero and at or below the variant&apos;s threshold. Normal movements cannot make a real bucket negative; a negative figure signals legacy or inconsistent data and should be reconciled.
      </p>
      <MobileCreateFab
        label="Create inventory record"
        items={[
          ...(canAdjust ? [{ href: '/inventory/adjustments#new-adjustment', label: 'Adjust inventory' }] : []),
          ...(canTransfer ? [{ href: '/transfers/new', label: 'Create transfer' }] : []),
        ]}
      />
    </div>
  );
}
