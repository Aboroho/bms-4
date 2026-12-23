import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Stock + Inventory page contracts, as source assertions.
 *
 * Both pages are server components, so their data boundaries (which tab fetches
 * what, which store ids reach a query) cannot be exercised in the component
 * test runner without a Next runtime. The invariants that keep the pages honest
 * are pinned here instead: lazy loading of the product list, permission-scoped
 * store selection, the removed adjustment/transfer shortcuts, and the corrected
 * bottom-nav route. Query behaviour itself is pinned by the integration tests.
 */
const read = (path: string) => readFileSync(path, 'utf8');

const INVENTORY_PAGE = 'src/app/(dashboard)/inventory/page.tsx';
const STOCK_PAGE = 'src/app/(dashboard)/stock/page.tsx';

describe('inventory page contract', () => {
  it('loads the product list and filter options only on the Products tab', () => {
    const page = read(INVENTORY_PAGE);
    // The summary aggregate is cheap and always loaded …
    expect(page).toContain('const summaryPromise = getInventorySummary(scopedStores, showCosts);');
    // … but the list and its options sit behind the products-tab guard.
    expect(page).toMatch(/const productsPromise =\s*tab === 'products'\s*\? Promise\.all\(\[/);
    expect(page).toContain('getInventoryOverview({');
    expect(page).toContain('getInventoryFilterOptions()');
  });

  it('scopes both tabs to inventory.view stores and ignores unauthorized store ids', () => {
    const page = read(INVENTORY_PAGE);
    expect(page).toContain("requireAggregatePermission('inventory.view')");
    expect(page).toContain('inventoryViewStoreIds(user)');
    // An unknown or unauthorized ?store= id falls back to the full permitted scope.
    expect(page).toContain('permittedIds.has(requestedStore)');
    expect(page).toContain('getInventorySummary(scopedStores');
  });

  it('preserves the tab and filters across pagination and tab links', () => {
    const page = read(INVENTORY_PAGE);
    expect(page).toContain("if (tab === 'products') search.set('tab', 'products');");
    expect(page).toContain('const tabHref = (nextTab: Tab) =>');
    expect(page).toContain('const makeHref = (nextPage: number) =>');
  });

  it('summarises all nine workflow buckets plus On hand, low stock and out of stock', () => {
    const page = read(INVENTORY_PAGE);
    for (const field of [
      'summary.available',
      'summary.booked',
      'summary.incomingTransit',
      'summary.outgoingTransit',
      'summary.damaged',
      'summary.complete',
      'summary.lost',
      'summary.inAir',
      'summary.lostInAir',
      'summary.onHand',
      'summary.lowStockVariants',
      'summary.outOfStockVariants',
    ]) {
      expect(page).toContain(field);
    }
    // The value card exists only with cost permission.
    expect(page).toContain('summary.inventoryValue');
    expect(page).toContain('if (showCosts)');
  });

  it('offers no adjustment, transfer, or FAB shortcuts on the inventory surface', () => {
    const sources = [
      INVENTORY_PAGE,
      'src/features/inventory/ui/components/inventory-product-list.tsx',
      'src/components/shared/product-variant-rows.tsx',
    ]
      .map(read)
      .join('\n');
    expect(sources).not.toContain('/inventory/adjustments');
    expect(sources).not.toContain('/stock/adjust');
    expect(sources).not.toContain('/stock/transfer');
    expect(sources).not.toMatch(/Create (a )?transfer/i);
    expect(sources).not.toMatch(/Adjust inventory/i);
  });

  it('takes stock emphasis classes from the plain module, not a client one', () => {
    // A server component cannot call helpers that live in a 'use client'
    // module; that renders an empty page at runtime (caught by the smoke run).
    const classes = read('src/features/inventory/ui/stock-classes.ts');
    expect(/^['"]use client['"]/m.test(classes)).toBe(false);
    expect(read(INVENTORY_PAGE)).toContain("from '@/features/inventory/ui/stock-classes'");
  });
});

describe('stock page contract', () => {
  it('guards the aggregate read and keeps no inventory-management header button', () => {
    const page = read(STOCK_PAGE);
    expect(page).toContain("requireAggregatePermission('inventory.stock.view')");
    expect(page).not.toContain('Inventory management');
    expect(page).not.toContain('/inventory?tab=');
  });
});

describe('bottom navigation contract', () => {
  it('routes Stock to /stock and keeps Inventory as its own entry', () => {
    const shell = read('src/components/layout/app-shell.tsx');
    expect(shell).toContain("{ href: '/stock', label: 'Stock' }");
    expect(shell).toContain("{ href: '/inventory', label: 'Inventory' }");
  });
});
