import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Order detail page contracts, as source assertions.
 *
 * The page and the tab panels are server components, so the hierarchy and
 * gating invariants are pinned on the source itself (the same approach as the
 * inventory page contract). Interactive behaviour lives in the UI suite.
 */
const read = (path: string) => readFileSync(path, 'utf8');

const PAGE = 'src/app/(dashboard)/orders/[id]/page.tsx';
const FINANCIAL_TAB = 'src/features/orders/ui/components/order-detail-financial-tab.tsx';
const TABS = 'src/features/orders/ui/components/order-detail-tabs.tsx';
const COURIER_PANEL = 'src/features/courier/ui/components/courier-panel.tsx';
const CUSTOMER_COURIER_TAB = 'src/features/orders/ui/components/order-detail-customer-courier-tab.tsx';

describe('order detail header hierarchy', () => {
  it('orders the header as breadcrumb, order number, timestamps, then status facts', () => {
    const page = read(PAGE);
    // The timestamps no longer sit above PageHeader — they live inside the
    // header description, directly under the order number.
    expect(page).not.toMatch(/Creation\/dispatch timestamps above the Order ID/);
    const title = page.indexOf('<span className="min-w-0 break-all">{order.code}</span>');
    const timestamps = page.indexOf('<span className="font-medium text-foreground">Created</span>');
    const statuses = page.indexOf('<p className="text-xs font-medium leading-none text-muted-foreground">Order</p>');
    expect(title).toBeGreaterThan(-1);
    expect(timestamps).toBeGreaterThan(title);
    expect(statuses).toBeGreaterThan(timestamps);
    // The breadcrumb is rendered by the shared PageHeader above the title.
    expect(page).toContain("breadcrumbs={[{ label: 'Orders', href: '/orders' }, { label: order.code }]}");
    // Undispatched orders keep a clear "not yet" value.
    expect(page).toContain("{order.dispatchedAt ? formatDateTime(order.dispatchedAt) : 'not yet'}");
  });

  it('keeps the order, courier and store facts in the header and Settlement nowhere near it', () => {
    const page = read(PAGE);
    expect(page).toContain('<StatusBadge status={order.status} label={internalStatusDisplay} />');
    expect(page).toContain('<StatusBadge status={order.courierStatus} />');
    expect(page).toContain('{order.store.name}</Badge>');
    // Settlement is financial information: gone from the header entirely.
    expect(page).not.toContain('order.settlementStatus');
    expect(page).not.toContain('>Settlement<');
  });
});

describe('order detail action bar placement', () => {
  it('renders one dedicated action bar below the header and no second next-steps or label section', () => {
    const page = read(PAGE);
    expect(page).toContain('<OrderActionBar');
    expect(page).not.toContain('OrderNextSteps');
    expect(page).not.toContain('OrderLabelManager');
    expect(page).not.toContain('actions={');
    // The old standalone section order is gone: nothing between the header and
    // the hold/collection blocks except the one action bar.
    const bar = page.indexOf('<OrderActionBar');
    const hold = page.indexOf('{order.holdUntil ? (');
    expect(bar).toBeGreaterThan(-1);
    expect(hold).toBeGreaterThan(bar);
  });

  it('shows COD and Collected as one compact horizontal row, with in-store keeping Total collected', () => {
    const page = read(PAGE);
    // One compact row of small tabular figures — no stacked cards, no
    // explanatory sentences (the breakdown lives in the Financial summary tab).
    expect(page).toContain('data-order-collection-row');
    expect(page).toContain('COD due');
    expect(page).toContain('formatMoney(codDue)');
    expect(page).toContain('formatMoney(financials.totalCollected)');
    expect(page).not.toContain('Courier Collectable (COD)');
    expect(page).not.toContain('Amount the courier is expected to collect.');
    expect(page).not.toContain('Actual amount collected by the courier.');
    // The underlying formulas are untouched.
    expect(page).not.toContain('outstandingAfterCollections(');
    // The IN_STORE presentation keeps a compact single Total collected figure.
    expect(page).toContain('Total collected');
  });
});

describe('settlement status visibility', () => {
  it('lives only inside the permission-gated Financial summary tab', () => {
    const tab = read(FINANCIAL_TAB);
    expect(tab).toContain('>Settlement status<');
    expect(tab).toContain('<StatusBadge status={order.settlementStatus} />');

    // The tab itself is added only when the viewer may see the financial
    // summary — super admin or audit.accounting — and the gate is server-side.
    const tabs = read(TABS);
    expect(tabs).toContain("...(canViewFinancialSummary ? [{ value: 'financial-summary', label: 'Financial summary' }] : [])");
    expect(tabs).toContain("...(canViewFinancialSummary ? { 'financial-summary': <OrderDetailFinancialTab {...props} /> } : {})");
    const page = read(PAGE);
    expect(page).toContain('canViewFinancialSummary={canViewFinancialSummary}');
  });
});

describe('courier panel keeps its safeguards without owning dispatch', () => {
  it('has no Mark dispatched button, dispatch dialog or Send to courier duplicate', () => {
    const panel = read(COURIER_PANEL);
    expect(panel).not.toContain('Mark dispatched');
    expect(panel).not.toContain('Confirm dispatch');
    expect(panel).not.toContain('dispatchOrder');
    expect(panel).not.toContain('markOrderDispatchedAction');
    expect(panel).not.toContain('Send to Courier');
    expect(panel).not.toContain('BookConsignmentDialog');
    // The remaining courier-dimension operations stay.
    expect(panel).toContain('Resume to ready');
    expect(panel).toContain('Cancel parcel');
    expect(panel).toContain('Sync status');
  });

  it('keeps dispatch eligibility server-side and store-scoped for the action bar', () => {
    const page = read(PAGE);
    expect(page).toContain('canDispatch={canDispatch}');
    expect(page).toContain('hasLiveConsignment={Boolean(order.consignment) && !order.consignment?.cancelledAt && order.courierStatus !== \'CANCELLED\'}');
    // Dispatch itself remains centralized in the existing transactional command.
    const action = read('src/features/orders/application/commands/dispatch-order.ts');
    expect(action).toContain('export async function dispatchOrderTx');
    expect(action).toContain("requireResourceStorePermission(user, order.storeId, 'orders.mark_dispatched')");
  });

  it('resolves the dispatch permission against the order\'s own store', () => {
    const model = read('src/features/orders/application/queries/order-detail-page.ts');
    expect(model).toContain("const canDispatch = !isCancelledExchange && canInStore(user, order.store.id, 'orders.mark_dispatched');");
    // And the customer/courier tab no longer passes a dispatch capability.
    const tab = read(CUSTOMER_COURIER_TAB);
    expect(tab).not.toContain('canDispatch');
  });
});

describe('order line image fallback and SKU navigation', () => {
  const MODEL = 'src/features/orders/application/queries/order-detail-page.ts';
  const FALLBACK = 'src/features/orders/domain/line-image-fallback.ts';

  it('fills missing historical line images from the current StockItem projection, outside the cached aggregate', () => {
    const model = read(MODEL);
    // The fallback runs in the PAGE loader, after the cache-backed
    // `getOrderDetail` — so it applies equally when the aggregate comes from
    // Redis, and the cached payload itself is neither expanded nor written.
    const loadStart = model.indexOf('export async function loadOrderDetailPage');
    const fallbackAt = model.indexOf('stockItemIdsNeedingImageFallback(order.lines)');
    expect(loadStart).toBeGreaterThan(-1);
    expect(fallbackAt).toBeGreaterThan(loadStart);
    expect(model).toContain('order = { ...order, lines: applyOrderLineImageFallback(order.lines, liveImageByStockItemId) };');
    // The pure helpers own the rules; the loader never re-implements them.
    expect(model).not.toMatch(/imageUrl.*\?\?.*imageUrl.*trim/);
    const helper = read(FALLBACK);
    expect(helper).toContain('if (usableImage(line.imageUrl)) return line;');
  });

  it('issues ONE batched stock-item read, and none at all when no line needs a fallback', () => {
    const model = read(MODEL);
    // The read is guarded by the deduplicated id list — a query for every
    // line (N+1) must not appear.
    expect(model).toContain('if (fallbackStockItemIds.length > 0) {');
    expect(model).toContain('where: { id: { in: fallbackStockItemIds } },');
    expect(model.match(/prisma\.stockItem\.findMany/g) ?? []).toHaveLength(1);
    const helper = read(FALLBACK);
    expect(helper).toContain('const ids = new Set<string>();');
  });

  it('links SKUs to the canonical product route, permission-gated, from the aggregate\'s stock-item relationship', () => {
    const model = read(MODEL);
    expect(model).toContain('productHrefByLineId[line.id] = `/products/${productId}`;');
    // products.view is the catalogue permission; the link list itself is
    // built regardless and the UI gates rendering on the permission flag.
    expect(model).toContain("const canViewProducts = user.isSuperAdmin || can(user, 'products.view');");
    const tab = read('src/features/orders/ui/components/order-detail-line-items-tab.tsx');
    expect(tab).toContain('canViewProducts ? productHrefByLineId?.[line.id] : null');
    // The SKU text is preserved — the link never replaces the displayed SKU.
    expect(tab).toContain('{sku}');
  });
});
