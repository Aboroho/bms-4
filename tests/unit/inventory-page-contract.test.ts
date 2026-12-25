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

  it('uses the inventory read model and its own product list on the Products tab', () => {
    // Stock and Inventory share card primitives, but the Inventory Products
    // tab reads the inventory read model (getInventoryOverview) and renders the
    // Inventory product list — never the Stock page's read model or component.
    const page = read(INVENTORY_PAGE);
    expect(page).toContain("import { InventoryProductList } from '@/features/inventory/ui/components/inventory-product-list';");
    expect(page).toContain('getInventoryOverview');
    expect(page).not.toContain('getStockVisibilityPage');
    expect(page).not.toContain('StockProductList');
  });

  it('keeps the Stock page on its own read model and the four-bucket presentation', () => {
    const page = read(STOCK_PAGE);
    expect(page).toContain('getStockVisibilityPage');
    const shared = read('src/features/stock/shared.ts');
    // The Stock page shows exactly four buckets: Available, Booked, In air and
    // Incoming transit — Incoming transit on its own, never combined with
    // Outgoing transit, which is not a Stock-page figure at all.
    expect(shared).toContain("export const STOCK_PAGE_BUCKETS = [\n  { key: 'available', label: 'Available' },\n  { key: 'booked', label: 'Booked' },\n  { key: 'inAir', label: 'In air' },\n  { key: 'incomingTransit', label: 'Incoming transit' },\n] as const satisfies ReadonlyArray<{ key: StockFigureKey; label: string }>;");
    expect(shared).toContain("export const STOCK_PAGE_BREAKDOWN_FIGURES: ReadonlyArray<{\n  key: string;\n  label: string;\n  value: (row: StockStoreBreakdownRow) => number;\n}> = [\n  { key: 'available', label: 'Available', value: (row) => row.available },\n  { key: 'booked', label: 'Booked', value: (row) => row.booked },\n  { key: 'inAir', label: 'In air', value: (row) => row.inAir },\n  { key: 'incomingTransit', label: 'Incoming transit', value: (row) => row.incomingTransit },\n];");
    // The Stock page renders those four cells and nothing else. The single
    // stock-item row was extracted into StockItemRow, which the Stock page and
    // the Product Detail Inventory tab both render, so the four cells are
    // asserted there; the product-level row stays in the product list.
    const list = read('src/features/stock/ui/components/stock-product-list.tsx');
    const itemRow = read('src/features/stock/ui/components/stock-item-row.tsx');
    expect(itemRow).toContain('stockBucketCells(variant.figures)');
    expect(list).toContain('stockBucketCells(product.figures)');
    expect(list).toContain("from './stock-item-row'");
    expect(list).not.toMatch(/Outgoing transit|Lost in air|Damaged|On hand/);
    expect(itemRow).not.toMatch(/Outgoing transit|Lost in air|Damaged|On hand/);
  });

  it('shows every inventory bucket — Incoming and Outgoing transit apart — on the Inventory list', () => {
    const list = read('src/features/inventory/ui/components/inventory-product-list.tsx');
    expect(list).toContain("{ key: 'incomingTransit', label: 'Incoming transit'");
    expect(list).toContain("{ key: 'outgoingTransit', label: 'Outgoing transit'");
    expect(list).toContain("{ key: 'damaged', label: 'Damaged'");
    expect(list).toContain("{ key: 'lostInAir', label: 'Lost in air'");
    // Inventory keeps its own presentation: status indicator, per-store
    // figures and cost/value behind the cost permission.
    expect(list).toContain('StockIndicator');
    expect(list).toContain('unitCost');
    expect(list).toContain('stockValue');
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
      'src/features/stock/ui/components/stock-product-list.tsx',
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

  it('keeps one action row per card: Quick view, Stores, expand — no Info button', () => {
    const list = read('src/features/stock/ui/components/stock-product-list.tsx');
    expect(list).not.toContain('Product info');
    expect(list).not.toContain('Info className');
    // The SKU link is the way into Product Detail.
    expect(list).toContain('href={detailHref}');
    // Product-level actions live in ONE dedicated footer row along the bottom of
    // the card, the same on desktop and mobile, with the expand control last and
    // pushed to the far right. They never sit beside the SKU or the figures.
    const actions = list.slice(list.indexOf('actions={'));
    expect(actions.indexOf('storesButton')).toBeGreaterThan(-1);
    expect(actions.indexOf('<ExpandToggle')).toBeGreaterThan(actions.indexOf('storesButton'));
    expect(list).toContain('className="ml-auto"');
    expect(list).not.toContain('desktopActions=');
    expect(list).not.toContain('mobileActions=');
    const rows = read('src/components/shared/product-variant-rows.tsx');
    expect(rows).toContain('data-slot="product-card-footer"');
    expect(rows).toContain('data-slot="variant-card-footer"');
    // Variant-level actions get their own footer row too, and the variant card
    // no longer expands into an inline store panel.
    expect(rows).not.toContain('expand?:');
  });

  it('shows only the Available quantity in Quick view', () => {
    const dialog = read('src/features/stock/ui/components/quick-view-dialog.tsx');
    expect(dialog).toContain('AVAILABLE_BUCKET');
    expect(dialog).toContain("'available'");
    // No other inventory bucket is rendered in the matrix.
    expect(dialog).not.toContain('STOCK_BUCKETS');
    expect(dialog).not.toMatch(/Booked|In Air|Incoming/i);
  });

  it('keeps the summary card headings and values visible on every viewport but hides only the explanatory copy on phones', () => {
    const page = read(INVENTORY_PAGE);
    // Heading + value always render …
    expect(page).toContain('<p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{card.label}</p>');
    // … the descriptive sentence is the only part hidden below sm.
    expect(page).toMatch(/<p className="hidden text-xs text-muted-foreground sm:block">\{card\.copy\}<\/p>/);
    expect(page).not.toMatch(/<p className="text-xs text-muted-foreground">\{card\.copy\}<\/p>/);
  });

  it('keeps the Both scope label and the ten-figure inventory order (On hand derived, never a bucket)', () => {
    const shared = read('src/features/stock/shared.ts');
    // The ten inventory figures in the required order; On hand is derived.
    // The Stock page deliberately does NOT show them all — it uses
    // STOCK_PAGE_BUCKETS (four entries, pinned above).
    expect(shared).toContain("export const STOCK_BUCKETS = [\n  { key: 'onHand', label: 'On hand' },\n  { key: 'available', label: 'Available' },\n  { key: 'booked', label: 'Booked' },\n  { key: 'incomingTransit', label: 'Incoming transit' },\n  { key: 'outgoingTransit', label: 'Outgoing transit' },\n  { key: 'damaged', label: 'Damaged' },\n  { key: 'complete', label: 'Complete' },\n  { key: 'lost', label: 'Lost' },\n  { key: 'inAir', label: 'In air' },\n  { key: 'lostInAir', label: 'Lost in air' },");
    expect(shared).not.toContain("{ key: 'NULL'");
    const figure = read('src/features/stock/ui/components/stock-figure.tsx');
    expect(figure).toContain('Order scope (visible scope)');
    // The Stock page renders the four-bucket grid — once for the product row in
    // the product list and once for the extracted stock-item row, which is
    // shared with Product Detail. The Inventory list renders the ten inventory
    // figures as five columns.
    const list = read('src/features/stock/ui/components/stock-product-list.tsx');
    expect(list.match(/cellsColumns=\{4\}/g)).toHaveLength(1);
    const itemRow = read('src/features/stock/ui/components/stock-item-row.tsx');
    expect(itemRow.match(/cellsColumns=\{4\}/g)).toHaveLength(1);
    const inventoryList = read('src/features/inventory/ui/components/inventory-product-list.tsx');
    expect(inventoryList.match(/cellsColumns=\{5\}/g)).toHaveLength(2);
    // The breakdown dialog lists the four Stock-page figures per store and keeps
    // the scope labels — Order creation, Stock visibility and Both — unrenamed.
    const breakdown = read('src/features/stock/ui/components/store-breakdown-dialog.tsx');
    expect(breakdown).toContain("const SCOPE_LABEL: Record<'ORDER' | 'STOCK_VIEW' | 'BOTH', string> = {");
    expect(breakdown).toContain("ORDER: 'Order creation',");
    expect(breakdown).toContain("STOCK_VIEW: 'Stock visibility',");
    expect(breakdown).toContain("BOTH: 'Both',");
    expect(breakdown).toContain('SCOPE_LABEL[row.scope]');
    expect(breakdown).toContain('STOCK_PAGE_BREAKDOWN_FIGURES');
    // The server-side scope resolution keeps the three-value store scope.
    const visibility = read('src/features/stock/application/queries/stock-visibility.ts');
    expect(visibility).toContain("function scopeLabelFor(scopes: StoreScopes, storeId: string): 'ORDER' | 'STOCK_VIEW' | 'BOTH' {");
    expect(visibility).toContain("if (inOrder && inStock) return 'BOTH';");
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
