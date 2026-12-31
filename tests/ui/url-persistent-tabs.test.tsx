import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import userEvent from '@testing-library/user-event';

import { ProductDetailTabs } from '@/features/catalogue/ui/components/product-detail-tabs';
import { OrderDetailTabsShell } from '@/features/orders/ui/components/order-detail-tabs-shell';
import { CourierPaymentTabs } from '@/features/payments/ui/components/courier-payment-tabs';

/**
 * URL-persistent tabs.
 *
 * The browser-history contract under test: switching a tab REPLACES the
 * current history entry (never pushes), the URL is the single source of truth
 * (so opening/sharing a URL, reloading and Back/Forward all restore the tab),
 * invalid or permission-withheld tab values fall back safely, and every
 * unrelated query parameter survives. In the running app, Next.js re-renders a
 * client component after `history.replaceState`/popstate with the new search
 * params; the tests simulate that sync step by updating the mocked
 * `useSearchParams` and re-rendering — which is exactly the re-render the
 * router performs.
 */

const nav = vi.hoisted(() => ({
  search: new URLSearchParams(),
  pathname: '/products/p1',
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => nav.search,
  usePathname: () => nav.pathname,
}));

let replaceState: ReturnType<typeof vi.spyOn>;
let pushState: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  nav.search = new URLSearchParams();
  nav.pathname = '/products/p1';
  replaceState = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});
  pushState = vi.spyOn(window.history, 'pushState').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Applies the URL the hook wrote, as Next.js does after replaceState/popstate. */
function syncFromLastReplaceState(rerender: (ui: React.ReactElement) => void, ui: React.ReactElement) {
  const url = replaceState.mock.calls.at(-1)?.[2] as string;
  nav.search = new URLSearchParams(url.split('?')[1] ?? '');
  rerender(ui);
}

const productTabs = [
  { id: 'overview', label: 'Overview', content: <div>Overview panel</div> },
  { id: 'variants', label: 'Variants & pricing', content: <div>Variants panel</div> },
  { id: 'inventory', label: 'Inventory', content: <div>Inventory panel</div> },
  { id: 'activity', label: 'Activity', content: <div>Activity panel</div> },
];

describe('product detail tabs (client-owned)', () => {
  it('writes the selected tab to the URL with replaceState — never pushState', async () => {
    const user = userEvent.setup();
    const view = render(<ProductDetailTabs tabs={productTabs} />);
    expect(screen.getByText('Overview panel')).toBeVisible();

    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(replaceState.mock.calls.at(-1)?.[2]).toBe('/products/p1?tab=activity');
    expect(pushState).not.toHaveBeenCalled();

    // The URL is the source of truth: once the router syncs, the tab matches.
    syncFromLastReplaceState(view.rerender, <ProductDetailTabs tabs={productTabs} />);
    expect(screen.getByText('Activity panel')).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Activity' })).toHaveAttribute('data-state', 'active');
    // Switching among several tabs keeps replacing — Back cannot cycle tabs.
    await user.click(screen.getByRole('tab', { name: 'Inventory' }));
    expect(replaceState.mock.calls.at(-1)?.[2]).toBe('/products/p1?tab=inventory');
    expect(pushState).not.toHaveBeenCalled();
  });

  it('removes the parameter again when the default tab is re-selected', async () => {
    const user = userEvent.setup();
    nav.search = new URLSearchParams('tab=activity');
    render(<ProductDetailTabs tabs={productTabs} />);
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(replaceState.mock.calls.at(-1)?.[2]).toBe('/products/p1');
  });

  it('restores the tab from a direct URL, reload, or Back/Forward', () => {
    nav.search = new URLSearchParams('tab=inventory');
    render(<ProductDetailTabs tabs={productTabs} />);
    expect(screen.getByText('Inventory panel')).toBeVisible();

    cleanup();
    nav.search = new URLSearchParams('tab=activity');
    render(<ProductDetailTabs tabs={productTabs} />);
    expect(screen.getByText('Activity panel')).toBeVisible();
  });

  it('falls back to the first tab for an invalid value, without rewriting the URL', () => {
    nav.search = new URLSearchParams('tab=does-not-exist');
    render(<ProductDetailTabs tabs={productTabs} />);
    expect(screen.getByText('Overview panel')).toBeVisible();
    // No loop: an invalid value never triggers a URL rewrite of its own.
    expect(replaceState).not.toHaveBeenCalled();
    expect(screen.queryByRole('tab', { name: 'does-not-exist' })).not.toBeInTheDocument();
  });

  it('a `?variant=` deep link opens Inventory by default; an explicit tab wins', async () => {
    nav.search = new URLSearchParams('variant=stock-1');
    render(<ProductDetailTabs tabs={productTabs} defaultTab="inventory" />);
    expect(screen.getByText('Inventory panel')).toBeVisible();

    cleanup();
    nav.search = new URLSearchParams('variant=stock-1&tab=activity');
    render(<ProductDetailTabs tabs={productTabs} defaultTab="inventory" />);
    expect(screen.getByText('Activity panel')).toBeVisible();
    // ProductDetailTabs mounts only the active panel, so the Inventory content
    // is not merely hidden — it is absent.
    expect(screen.queryByText('Inventory panel')).not.toBeInTheDocument();
  });

  it('preserves the variant parameter and all other parameters when switching tabs', async () => {
    const user = userEvent.setup();
    nav.search = new URLSearchParams('variant=stock-1&foo=bar');
    const view = render(<ProductDetailTabs tabs={productTabs} defaultTab="inventory" />);

    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(replaceState.mock.calls.at(-1)?.[2]).toBe('/products/p1?variant=stock-1&foo=bar&tab=activity');

    // Back to the variant-default tab: the tab parameter is dropped, the
    // variant parameter stays and still opens Inventory.
    syncFromLastReplaceState(view.rerender, <ProductDetailTabs tabs={productTabs} defaultTab="inventory" />);
    await user.click(screen.getByRole('tab', { name: 'Inventory' }));
    expect(replaceState.mock.calls.at(-1)?.[2]).toBe('/products/p1?variant=stock-1&foo=bar');
  });

  it('deduplicates a repeated tab parameter when replacing it', async () => {
    const user = userEvent.setup();
    nav.search = new URLSearchParams('tab=bogus&tab=activity&variant=stock-1');
    render(<ProductDetailTabs tabs={productTabs} />);
    await user.click(screen.getByRole('tab', { name: 'Inventory' }));
    const url = String(replaceState.mock.calls.at(-1)?.[2]);
    const written = new URLSearchParams(url.split('?')[1]);
    expect(written.getAll('tab')).toEqual(['inventory']);
    expect(written.get('variant')).toBe('stock-1');
  });

  it('keeps the location hash when switching tabs', async () => {
    const user = userEvent.setup();
    window.location.hash = '#reviews';
    render(<ProductDetailTabs tabs={productTabs} />);
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(replaceState.mock.calls.at(-1)?.[2]).toBe('/products/p1?tab=activity#reviews');
    window.location.hash = '';
  });
});

const orderSections = [
  { value: 'line-items', label: 'Overview and Items' },
  { value: 'exchange', label: 'Exchange' },
  { value: 'financial-summary', label: 'Financial summary' },
];
const orderPanels: Record<string, React.ReactNode> = {
  'line-items': <div>Line items panel</div>,
  exchange: <div>Exchange panel</div>,
  'financial-summary': <div>Financial panel</div>,
};

describe('order detail section tabs (client-owned, permission-shaped)', () => {
  it('persists the section in the URL and replaces instead of pushing', async () => {
    const user = userEvent.setup();
    const view = render(<OrderDetailTabsShell sections={orderSections} panels={orderPanels} />);

    await user.click(screen.getByRole('tab', { name: 'Exchange' }));
    expect(replaceState.mock.calls.at(-1)?.[2]).toBe('/products/p1?tab=exchange');
    expect(pushState).not.toHaveBeenCalled();
    syncFromLastReplaceState(view.rerender, <OrderDetailTabsShell sections={orderSections} panels={orderPanels} />);
    expect(screen.getByText('Exchange panel')).toBeVisible();
  });

  it('a URL naming a withheld section never exposes it — it falls back to the first available', () => {
    // `sections` is what the server rendered AFTER permissions: financial
    // summary withheld means the URL cannot conjure it.
    nav.pathname = '/orders/o1';
    nav.search = new URLSearchParams('tab=financial-summary');
    render(<OrderDetailTabsShell sections={orderSections.filter((section) => section.value !== 'financial-summary')} panels={{ 'line-items': orderPanels['line-items'], exchange: orderPanels.exchange }} />);
    expect(screen.queryByRole('tab', { name: 'Financial summary' })).not.toBeInTheDocument();
    expect(screen.queryByText('Financial panel')).not.toBeInTheDocument();
    expect(screen.getByText('Line items panel')).toBeVisible();
    // The URL is left alone (no rewrite loop for invalid values).
    expect(replaceState).not.toHaveBeenCalled();
  });

  it('preserves unrelated query parameters on the order page', async () => {
    const user = userEvent.setup();
    nav.pathname = '/orders/o1';
    nav.search = new URLSearchParams('store=3&q=urgent');
    const view = render(<OrderDetailTabsShell sections={orderSections} panels={orderPanels} />);
    await user.click(screen.getByRole('tab', { name: 'Exchange' }));
    expect(replaceState.mock.calls.at(-1)?.[2]).toBe('/orders/o1?store=3&q=urgent&tab=exchange');
    syncFromLastReplaceState(view.rerender, <OrderDetailTabsShell sections={orderSections} panels={orderPanels} />);
    await user.click(screen.getByRole('tab', { name: 'Overview and Items' }));
    expect(replaceState.mock.calls.at(-1)?.[2]).toBe('/orders/o1?store=3&q=urgent');
  });
});

describe('courier payment reconciliation tabs (client wrapper, server panels)', () => {
  const ui = (matched = 'Matched panel', removed = 'Removed panel', unmatched = 'Unmatched panel') => (
    <CourierPaymentTabs
      matched={matched}
      removed={removed}
      unmatched={unmatched}
      matchedCount={3}
      removedCount={1}
      unmatchedCount={2}
    />
  );

  it('defaults to Matched and persists the selection with replaceState', async () => {
    const user = userEvent.setup();
    nav.pathname = '/courier-payment/c1';
    const view = render(ui());
    expect(screen.getByText('Matched panel')).toBeVisible();

    await user.click(screen.getByRole('tab', { name: /Unmatched \(2\)/ }));
    expect(replaceState.mock.calls.at(-1)?.[2]).toBe('/courier-payment/c1?tab=unmatched');
    expect(pushState).not.toHaveBeenCalled();
    syncFromLastReplaceState(view.rerender, ui());
    expect(screen.getByText('Unmatched panel')).toBeVisible();
    expect(screen.queryByText('Matched panel')).not.toBeInTheDocument();
  });

  it('restores a deep-linked tab and falls back safely on an invalid one', () => {
    nav.pathname = '/courier-payment/c1';
    nav.search = new URLSearchParams('tab=removed');
    render(ui());
    expect(screen.getByText('Removed panel')).toBeVisible();

    cleanup();
    nav.search = new URLSearchParams('tab=nonsense');
    render(ui());
    expect(screen.getByText('Matched panel')).toBeVisible();
    expect(replaceState).not.toHaveBeenCalled();
  });
});

/*
 * The server-controlled tab pages (inventory, product list, admin stores, the
 * ecommerce site pages, rack views, reports, printing settings) render on the
 * server from `searchParams`, so their tab navigation is `<Link replace>` /
 * `router.replace` — a query change the server must react to, never
 * `history.replaceState` alone. These pages need a database to run, so the
 * navigation semantics are asserted against the source, matching the static
 * regression-guard pattern used elsewhere in this suite.
 */
describe('server-controlled tabs keep replacement semantics', () => {
  const read = (relative: string) => readFileSync(path.resolve(__dirname, '../..', relative), 'utf8');

  it('product list status tabs navigate with replace and no scroll jump', () => {
    const source = read('src/features/catalogue/ui/components/product-grid-list.tsx');
    // The status Link carries replace + scroll={false} alongside its href.
    expect(source).toContain('href={hrefs[tab.id]}');
    expect(source).toMatch(/replace\n\s+scroll=\{false\}\n\s+aria-current=\{isActive \? 'page' : undefined\}\n\s+data-status-tab=\{tab\.id\}/);
  });

  it('inventory tab links replace and its hrefs preserve unconsumed parameters', () => {
    const source = read('src/app/(dashboard)/inventory/page.tsx');
    expect(source).toContain('<Link href={tabHref(\'summary\')} replace scroll={false}');
    expect(source).toContain('<Link href={tabHref(\'products\')} replace scroll={false}');
    expect(source).toContain('extraParams');
    expect(source).toContain('search.set(\'tab\', \'products\')');
  });

  it('admin stores view links replace and keep other parameters', () => {
    const source = read('src/app/(dashboard)/admin/stores/page.tsx');
    expect(source).toContain('href={viewHref(key)}');
    expect(source).toMatch(/replace\n\s+scroll=\{false\}/);
    expect(source).toContain("searchParamsRecordToURLSearchParams(params)");
    expect(source).toContain("viewParams.delete('view')");
  });

  it('ecommerce content, integrations and tracking tab links replace', () => {
    for (const file of ['content', 'integrations', 'tracking']) {
      const source = read(`src/app/(site)/ecommerce/site/[siteId]/${file}/page.tsx`);
      expect(source).toMatch(/replace scroll=\{false\}/);
      expect(source).toContain('searchParamsRecordToURLSearchParams(query)');
    }
  });

  it('rack view and pending task links replace', () => {
    expect(read('src/app/(dashboard)/inventory/racks/page.tsx')).toMatch(/makeViewHref\(storeId, q, 'racks'\)\} replace scroll=\{false\}/);
    expect(read('src/app/(dashboard)/inventory/racks/pending/page.tsx')).toMatch(/taskHref\('IN'\)\} replace scroll=\{false\}/);
  });

  it('the report picker replaces instead of pushing', () => {
    const source = read('src/features/reports/ui/components/report-nav.tsx');
    expect(source.match(/replace\n\s+scroll=\{false\}/g)?.length).toBe(2);
  });

  it('printing settings still replaces and preserves the rest of the query string', () => {
    const source = read('src/features/pos/ui/components/printing/printing-workspace.tsx');
    expect(source).toContain("setQueryParam(new URLSearchParams(window.location.search), 'document', next)");
    expect(source).toContain("urlWithQuery('/settings/printing', search)");
    expect(source).toContain("{ scroll: false }");
  });
});
