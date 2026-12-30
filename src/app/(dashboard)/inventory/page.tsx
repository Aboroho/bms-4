import type { Metadata } from 'next';
import Link from 'next/link';
import { Boxes, Package, SlidersHorizontal } from 'lucide-react';

import { PageHeader } from '@/components/shared/page-header';
import { ResponsiveFilters, FilterField } from '@/components/shared/responsive-filters';
import { filterInputClass } from '@/components/shared/filters-bar';
import { Pagination } from '@/components/shared/pagination';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { availableClass } from '@/features/inventory/ui/stock-classes';
import { getInventoryFilterOptions } from '@/features/catalogue/server';
import { getInventoryOverview, getInventorySummary, type VariantAttributeFilter } from '@/features/inventory/server';
import { InventoryProductList } from '@/features/inventory/ui/components/inventory-product-list';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/utils';
import { can, inventoryViewStoreIds, requireAggregatePermission } from '@/lib/auth/authorize';
import { getStoreContext } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'Inventory' };

const PAGE_SIZE = 30;

/** Stock-status filter options (policy §5.1). */
const STATUS_FILTERS = [
  { value: 'ALL', label: 'All' },
  { value: 'LOW', label: 'Low stock' },
  { value: 'OUT', label: 'Out of stock' },
  { value: 'NORMAL', label: 'Healthy' },
  { value: 'NEGATIVE', label: 'Negative stock' },
] as const;

const LEGACY_TAB_VALUES = new Set(['ALL', 'LOW', 'OUT', 'NORMAL', 'NEGATIVE']);

type Tab = 'summary' | 'products';

function parseAttrFilters(raw: string[]): VariantAttributeFilter[] {
  const groups = new Map<string, Set<string>>();
  for (const entry of raw) {
    const [attributeId, valueId] = entry.split(':');
    if (!attributeId || !valueId) continue;
    const values = groups.get(attributeId) ?? new Set<string>();
    values.add(valueId);
    groups.set(attributeId, values);
  }
  return [...groups.entries()].map(([attributeId, valueIds]) => ({ attributeId, valueIds: [...valueIds] }));
}

/**
 * Inventory overview and products list.
 *
 * Two tabs: Summary (default) and Products/Variants. The Summary is scoped to
 * the stores the user holds `inventory.view` in — never the active store and
 * never an unauthorized store id from the URL — and is a full-scope aggregate
 * (independent of pagination and product filters). The Products tab uses the
 * inventory read model (`getInventoryOverview`) over the same permitted
 * stores, narrowed to the selected store when one is picked, so it shows every
 * inventory bucket — Incoming and Outgoing transit separately — plus status
 * and (with the cost permission) value and unit cost. It is the only tab that
 * loads the list and its options. Adjustments and transfers have their own
 * pages and navigation entries; this page is read-only.
 */
export default async function InventoryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireAggregatePermission('inventory.view');
  const context = await getStoreContext();
  const permittedIds = new Set(inventoryViewStoreIds(user));
  const permittedStores = context.stores.filter((store) => permittedIds.has(store.id));
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';

  const rawTab = first('tab');
  const legacyStatus = LEGACY_TAB_VALUES.has(rawTab) ? rawTab : '';
  const tab: Tab = rawTab === 'products' || legacyStatus ? 'products' : 'summary';

  const q = first('q');
  const categoryId = first('categoryId');
  const brandId = first('brandId');
  const stockStatus = first('stockStatus') || legacyStatus || 'ALL';
  const page = Math.max(1, Number(first('page') || 1));
  const attrRaw = (Array.isArray(params.attr) ? params.attr : params.attr ? [params.attr] : []).filter(
    (entry): entry is string => typeof entry === 'string',
  );
  const variantAttributeFilters = parseAttrFilters(attrRaw);

  // The store filter lists only permission-authorized stores; an unauthorized
  // id in the URL is ignored and the full permitted scope applies.
  const requestedStore = first('store');
  const storeId = requestedStore && requestedStore !== 'all' && permittedIds.has(requestedStore) ? requestedStore : null;
  const storeFilterValue = storeId ?? 'all';
  const scopedStores = storeId ? permittedStores.filter((store) => store.id === storeId) : permittedStores;
  const storeName = storeId ? (permittedStores.find((store) => store.id === storeId)?.name ?? 'Store') : 'All stores';

  const showCosts = user.isSuperAdmin || can(user, 'costs.view');

  const searchBase = { q, categoryId, brandId, stockStatus, store: storeFilterValue, attr: attrRaw };
  /*
   * Any query parameter this page does not consume itself (today: none; in the
   * future: whatever a filter or integration adds) must survive tab and
   * pagination changes — the tab component must not discard parameters just
   * because it does not use them.
   */
  const consumedKeys = new Set(['tab', 'page', 'q', 'categoryId', 'brandId', 'stockStatus', 'store', 'attr']);
  const extraParams = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (consumedKeys.has(key)) continue;
    if (Array.isArray(value)) {
      for (const entry of value) if (typeof entry === 'string') extraParams.append(key, entry);
    } else if (typeof value === 'string') {
      extraParams.set(key, value);
    }
  }
  const makeHref = (nextPage: number) => {
    const search = new URLSearchParams(extraParams);
    for (const [key, value] of Object.entries(searchBase)) {
      if (Array.isArray(value)) {
        for (const entry of value) search.append(key, entry);
      } else if (value && value !== 'ALL' && value !== 'all') {
        search.set(key, value);
      }
    }
    if (tab === 'products') search.set('tab', 'products');
    search.set('page', String(nextPage));
    return `/inventory?${search.toString()}`;
  };
  /*
   * Tab hrefs keep every current filter (and reset only the page, as before).
   * The Links render with `replace`: the tab is view state of THIS page, so
   * switching must not push a history entry. The server renders the panel
   * from the query, so the change goes through the router — never
   * history.replaceState alone.
   */
  const tabHref = (nextTab: Tab) => {
    const search = new URLSearchParams(extraParams);
    for (const [key, value] of Object.entries(searchBase)) {
      if (Array.isArray(value)) {
        for (const entry of value) search.append(key, entry);
      } else if (value && value !== 'ALL' && value !== 'all') {
        search.set(key, value);
      }
    }
    if (nextTab === 'products') search.set('tab', 'products');
    return `/inventory?${search.toString()}`;
  };

  // Summary: always fetched (it is cheap aggregation); the product list and
  // its filter options load ONLY on the Products/Variants tab.
  const summaryPromise = getInventorySummary(scopedStores, showCosts);
  const productsPromise =
    tab === 'products'
      ? Promise.all([
          getInventoryFilterOptions(),
          // The Products/Variants tab reads through the inventory overview
          // model over the user's inventory.view stores — NOT the Stock page's
          // read model — so every inventory bucket stays visible here.
          getInventoryOverview({
            storeId,
            stores: permittedStores.map((store) => ({ id: store.id, name: store.name })),
            storeTotalLabel: storeId ? storeName : 'All permitted stores',
            q,
            categoryId,
            brandId,
            stockStatus,
            variantAttributeFilters,
            page,
            pageSize: PAGE_SIZE,
            includeValue: showCosts,
          }),
        ])
      : null;
  const summary = await summaryPromise;
  const products = await productsPromise;

  const summaryCards: Array<{ label: string; value: number; copy: string; emphasize?: boolean; money?: boolean }> = [
    { label: 'Available', value: summary.available, copy: 'Sellable units physically available at the selected stores.', emphasize: true },
    { label: 'Booked', value: summary.booked, copy: 'Units reserved by orders that have not shipped yet.' },
    { label: 'Incoming transit', value: summary.incomingTransit, copy: 'Return or exchange units expected at a receiving store.' },
    { label: 'Outgoing transit', value: summary.outgoingTransit, copy: 'Units that left store custody for courier handoff or delivery.' },
    { label: 'Damaged', value: summary.damaged, copy: 'Non-saleable damaged units.' },
    { label: 'Complete', value: summary.complete, copy: 'Units that completed sale or handover.' },
    { label: 'Lost', value: summary.lost, copy: 'Units written off after dispatch or adjustment.' },
    { label: 'In air', value: summary.inAir, copy: 'Ordered from supplier, not yet received.' },
    { label: 'Lost in air', value: summary.lostInAir, copy: 'Purchase remainder closed as not received or lost.' },
    { label: 'On-hand units', value: summary.onHand, copy: 'Available + Booked: every unit physically held.' },
    { label: 'Low-stock variants', value: summary.lowStockVariants, copy: 'Available above zero and at or below the threshold.' },
    { label: 'Out-of-stock variants', value: summary.outOfStockVariants, copy: 'Available at zero or negative.' },
  ];
  if (showCosts) {
    summaryCards.push({
      label: 'Inventory value',
      value: summary.inventoryValue,
      copy: 'Variant cost × units held (On hand, Damaged, Incoming and Outgoing transit).',
      money: true,
    });
  }

  const activeFilterCount = [
    categoryId,
    brandId,
    stockStatus !== 'ALL' ? stockStatus : '',
    storeId ?? '',
    ...attrRaw,
  ].filter(Boolean).length;

  return (
    <div className="space-y-4">
      <PageHeader
        title="Inventory"
        description={`${storeName} — bucket totals and the product list for the stores you hold inventory view permission in.`}
        breadcrumbs={[{ label: 'Catalog' }, { label: 'Inventory' }]}
      />

      {/* Tab state lives in the URL so it survives refresh, pagination and filters. */}
      <div role="tablist" aria-label="Inventory views" className="flex flex-wrap gap-1">
        <Button asChild size="sm" variant={tab === 'summary' ? 'default' : 'ghost'} role="tab" aria-selected={tab === 'summary'}>
          <Link href={tabHref('summary')} replace scroll={false} aria-current={tab === 'summary' ? 'page' : undefined}>Summary</Link>
        </Button>
        <Button asChild size="sm" variant={tab === 'products' ? 'default' : 'ghost'} role="tab" aria-selected={tab === 'products'}>
          <Link href={tabHref('products')} replace scroll={false} aria-current={tab === 'products' ? 'page' : undefined}>Products / Variants</Link>
        </Button>
      </div>

      {/* The store scope applies to both tabs and only lists permitted stores. */}
      <form method="get" action="/inventory" className="flex w-full items-center gap-2 rounded-xl border border-border/80 bg-card/95 p-2">
        {tab === 'products' ? <input type="hidden" name="tab" value="products" /> : null}
        {q ? <input type="hidden" name="q" value={q} /> : null}
        {categoryId ? <input type="hidden" name="categoryId" value={categoryId} /> : null}
        {brandId ? <input type="hidden" name="brandId" value={brandId} /> : null}
        {stockStatus !== 'ALL' ? <input type="hidden" name="stockStatus" value={stockStatus} /> : null}
        {attrRaw.map((entry) => (
          <input key={entry} type="hidden" name="attr" value={entry} />
        ))}
        <label htmlFor="store-scope" className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <SlidersHorizontal className="size-3.5" aria-hidden /> Store
        </label>
        <select id="store-scope" name="store" defaultValue={storeFilterValue} className={`${filterInputClass()} min-w-0 flex-1`}>
          <option value="all">All permitted stores</option>
          {permittedStores.map((store) => (
            <option key={store.id} value={store.id}>{store.name}</option>
          ))}
        </select>
        <Button type="submit" size="sm" variant="secondary" className="shrink-0">Apply</Button>
      </form>

      {tab === 'summary' ? (
        <>
          {/* Every card stays visible at every width: a hidden figure is a
              figure nobody acts on. */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {summaryCards.map((card) => (
              <div key={card.label} className="min-w-0 rounded-xl border bg-card p-3">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{card.label}</p>
                {/* The explanatory copy is hidden on phones only; the heading
                    and the value always stay. */}
                <p className="hidden text-xs text-muted-foreground sm:block">{card.copy}</p>
                <p
                  className={cn(
                    'mt-1.5 break-words text-lg font-semibold tabular-nums sm:text-xl',
                    card.emphasize ? availableClass(card.value) : null,
                  )}
                >
                  {card.money ? formatMoney(card.value) : card.value}
                </p>
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            <Package className="mr-1 inline size-3" />
            On hand is Available + Booked, never a ledger bucket of its own. Null has no balance and is never counted. Every bucket,
            including In air and Lost in air, belongs to the stores selected above.
          </p>
        </>
      ) : (
        <>
          <ResponsiveFilters
            defaultHeight={0.68}
            action="/inventory"
            activeCount={activeFilterCount}
            clearHref={`/inventory?tab=products${storeId ? `&store=${encodeURIComponent(storeId)}` : ''}`}
            title="Filter inventory"
            description="Narrow the product list by category, brand, stock status or variant attributes."
            search={
              <form method="get" action="/inventory" className="flex w-full items-center gap-2">
                <input type="hidden" name="tab" value="products" />
                {storeFilterValue !== 'all' ? <input type="hidden" name="store" value={storeFilterValue} /> : null}
                {categoryId ? <input type="hidden" name="categoryId" value={categoryId} /> : null}
                {brandId ? <input type="hidden" name="brandId" value={brandId} /> : null}
                {stockStatus !== 'ALL' ? <input type="hidden" name="stockStatus" value={stockStatus} /> : null}
                {attrRaw.map((entry) => (
                  <input key={entry} type="hidden" name="attr" value={entry} />
                ))}
                <div className="relative min-w-0 flex-1">
                  <label htmlFor="q" className="sr-only">Search inventory</label>
                  <input id="q" name="q" defaultValue={q} placeholder="Product or SKU" className={`${filterInputClass()} w-full`} />
                </div>
                <Button type="submit" size="sm" variant="secondary" className="shrink-0">Search</Button>
              </form>
            }
          >
            {q ? <input type="hidden" name="q" value={q} /> : null}
            <input type="hidden" name="tab" value="products" />
            <input type="hidden" name="store" value={storeFilterValue} />
            <FilterField label="Category">
              <select id="categoryId" name="categoryId" defaultValue={categoryId} className={`${filterInputClass()} w-full`}>
                <option value="">All categories</option>
                {products?.[0].categories.map((category) => (
                  <option key={category.id} value={category.id}>{category.name}</option>
                ))}
              </select>
            </FilterField>
            <FilterField label="Brand">
              <select id="brandId" name="brandId" defaultValue={brandId} className={`${filterInputClass()} w-full`}>
                <option value="">All brands</option>
                {products?.[0].brands.map((brand) => (
                  <option key={brand.id} value={brand.id}>{brand.name}</option>
                ))}
              </select>
            </FilterField>
            <FilterField label="Stock status">
              <select id="stockStatus" name="stockStatus" defaultValue={stockStatus} className={`${filterInputClass()} w-full`}>
                {STATUS_FILTERS.map((filter) => (
                  <option key={filter.value} value={filter.value}>{filter.label}</option>
                ))}
              </select>
            </FilterField>
            {products?.[0].attributes.map((attribute) => (
              <FilterField key={attribute.id} label={attribute.name}>
                <div className="flex flex-wrap gap-1.5">
                  {attribute.values.map((value) => {
                    const entry = `${attribute.id}:${value.id}`;
                    return (
                      <label
                        key={value.id}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs"
                      >
                        <input
                          type="checkbox"
                          name="attr"
                          value={entry}
                          defaultChecked={attrRaw.includes(entry)}
                          className="size-3.5 accent-primary"
                        />
                        {value.value}
                      </label>
                    );
                  })}
                </div>
              </FilterField>
            ))}
          </ResponsiveFilters>

          {products && products[1].rows.length === 0 ? (
            <EmptyState
              icon={Boxes}
              title={products[1].total === 0 ? 'No inventory items' : 'Nothing matches these filters'}
              description={
                products[1].total === 0
                  ? 'Active products appear here with zero stock and update as purchases, transfers and adjustments are recorded.'
                  : 'Try a different store, category, brand or stock status.'
              }
            />
          ) : products ? (
            <>
              <InventoryProductList rows={products[1].rows} showValue={showCosts} />
              <Pagination page={page} pageSize={PAGE_SIZE} total={products[1].total} makeHref={makeHref} />
            </>
          ) : null}

          <p className="text-xs text-muted-foreground">
            <Package className="mr-1 inline size-3" />
            Low stock means the Available balance is above zero and at or below the variant&apos;s threshold. Normal movements cannot make a
            real bucket negative; a negative figure signals legacy or inconsistent data and should be reconciled.
          </p>
        </>
      )}
    </div>
  );
}
