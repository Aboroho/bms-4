import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ECOMMERCE_SITE_NAV, ECOMMERCE_SITE_TABS, ecommerceSiteHref } from '@/features/ecommerce/ui/site-dashboard/site-nav-config';

/**
 * Site-management consolidation: the structural invariants of the single
 * canonical Ecommerce site dashboard.
 *
 * These are filesystem and module assertions rather than rendered-page tests,
 * because the requirements they pin are structural — one dashboard, fourteen
 * pages, no duplicate implementations, no inherited BMS shell — and a rendered
 * test would not notice a re-introduced duplicate elsewhere in the tree.
 */

const APP_DIR = 'src/app';
const SITE_DASHBOARD_DIR = join(APP_DIR, '(site)', 'ecommerce', 'site', '[siteId]');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

describe('Ecommerce site dashboard structure', () => {
  it('has its own route group OUTSIDE the main BMS dashboard', () => {
    expect(existsSync(join(APP_DIR, '(site)', 'ecommerce', 'site', '[siteId]', 'layout.tsx'))).toBe(true);
    // It must not live under (dashboard), which renders the AppShell.
    expect(existsSync(join(APP_DIR, '(dashboard)', 'ecommerce', 'site'))).toBe(false);
  });

  it('does not import or inherit the main BMS shell, navigation or store selector', () => {
    const files = walk(join(APP_DIR, '(site)'));
    const forbidden = [
      'AppShell', 'app-shell', 'SidebarNav', 'components/layout/sidebar',
      'components/layout/topbar', 'StoreSelect', 'visibleGroups', 'resolveStoreScopes',
      'CartProvider', 'CartDrawer',
    ];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      // Inspect the import statements themselves — a doc comment that *explains*
      // the exclusion is fine, an actual import is not.
      const imports = source
        .split('\n')
        .filter((line) => /^\s*import\b|^\s*\}?\s*from\s*['"]/.test(line))
        .join('\n');
      for (const needle of forbidden) {
        expect(imports.includes(needle), `${file} must not import ${needle}`).toBe(false);
      }
    }
  });

  it('resolves and authorizes the site on the server in the layout, never trusting the URL', () => {
    const layout = readFileSync(join(SITE_DASHBOARD_DIR, 'layout.tsx'), 'utf8');
    expect(layout).toContain('getEcommerceSiteAdmin');
    expect(layout).toMatch(/notFound\(\)/);
    // The permission check happens before anything is rendered.
    expect(layout).toContain('ecommerce.view');
    expect(layout).toContain('getPermittedUser');
  });

  it('exposes exactly fourteen dedicated pages', () => {
    expect(ECOMMERCE_SITE_NAV).toHaveLength(14);
    expect(ECOMMERCE_SITE_NAV.map((item) => item.label)).toEqual([
      'Overview', 'General', 'Catalogue', 'Stores & inventory', 'Delivery', 'Payments',
      'Content', 'SEO', 'Reviews', 'Customers', 'Integrations', 'Tracking', 'Analytics', 'API Playground',
    ]);
  });

  it('has a real page file behind every navigation entry', () => {
    for (const item of ECOMMERCE_SITE_NAV) {
      const page = item.segment ? join(SITE_DASHBOARD_DIR, item.segment, 'page.tsx') : join(SITE_DASHBOARD_DIR, 'page.tsx');
      expect(existsSync(page), `${item.label} → ${page}`).toBe(true);
    }
  });

  it('builds every navigation href inside the selected site only', () => {
    for (const item of ECOMMERCE_SITE_NAV) {
      const href = ecommerceSiteHref('site-abc', item.segment);
      expect(href.startsWith('/ecommerce/site/site-abc')).toBe(true);
      expect(href).not.toContain('/cms/');
      expect(href).not.toMatch(/^\/ecommerce\/site-abc/);
    }
  });

  it('groups closely related submodules as tabs rather than separate pages', () => {
    expect(ECOMMERCE_SITE_TABS.content.map((tab) => tab.label)).toEqual(['Pages', 'Banners']);
    expect(ECOMMERCE_SITE_TABS.integrations.map((tab) => tab.label)).toEqual(['API credentials', 'API documentation']);
    expect(ECOMMERCE_SITE_TABS.tracking.map((tab) => tab.label)).toEqual(['Configuration', 'Event logs']);
  });

  it('provides separate API consumer and API manager documentation routes', () => {
    expect(existsSync(join(SITE_DASHBOARD_DIR, 'integrations', 'docs', 'page.tsx'))).toBe(true);
    expect(existsSync(join(SITE_DASHBOARD_DIR, 'integrations', 'manage', 'page.tsx'))).toBe(true);
    const consumer = readFileSync(join(SITE_DASHBOARD_DIR, 'integrations', 'docs', 'page.tsx'), 'utf8');
    const manager = readFileSync(join(SITE_DASHBOARD_DIR, 'integrations', 'manage', 'page.tsx'), 'utf8');
    expect(consumer).toContain('EcommerceApiUserDocs');
    expect(manager).toContain('EcommerceApiManagerDocs');
    expect(consumer).not.toContain('EcommerceApiManagerDocs');
    expect(manager).not.toContain('EcommerceApiUserDocs');
  });

  it('authorizes the site on every page, not only in the layout', () => {
    for (const item of ECOMMERCE_SITE_NAV) {
      const page = item.segment ? join(SITE_DASHBOARD_DIR, item.segment, 'page.tsx') : join(SITE_DASHBOARD_DIR, 'page.tsx');
      const source = readFileSync(page, 'utf8');
      expect(source.includes('getEcommerceSiteAdmin'), `${item.label} must resolve the site server-side`).toBe(true);
      expect(source.includes('requirePermission') || source.includes('getPermittedUser'), `${item.label} must check permission`).toBe(true);
    }
  });

  it('links every cross-reference inside the consolidated dashboard, never to a legacy route', () => {
    for (const file of walk(SITE_DASHBOARD_DIR)) {
      const source = readFileSync(file, 'utf8');
      expect(source.includes('href={`/cms/'), `${file} links to the removed /cms dashboard`).toBe(false);
      expect(source.includes('href={`/ecommerce/${'), `${file} links to the removed legacy dashboard`).toBe(false);
      expect(source.includes('Classic admin'), `${file} still offers the removed Classic admin`).toBe(false);
    }
  });
});

describe('obsolete site-management routes', () => {
  const legacyPages = [
    join(APP_DIR, '(dashboard)', 'cms', 'page.tsx'),
    join(APP_DIR, '(dashboard)', 'cms', '[siteId]', 'page.tsx'),
    join(APP_DIR, '(dashboard)', 'cms', '[siteId]', 'general', 'page.tsx'),
    join(APP_DIR, '(dashboard)', 'cms', '[siteId]', 'api', 'page.tsx'),
    join(APP_DIR, '(dashboard)', 'cms', 'store-payments', '[storeId]', 'page.tsx'),
    join(APP_DIR, '(dashboard)', 'ecommerce', '[siteId]', 'page.tsx'),
    join(APP_DIR, '(dashboard)', 'ecommerce', '[siteId]', 'config', 'page.tsx'),
    join(APP_DIR, '(dashboard)', 'ecommerce', '[siteId]', 'keys', 'page.tsx'),
    join(APP_DIR, '(dashboard)', 'ecommerce', '[siteId]', 'catalog', 'page.tsx'),
  ];

  it.each(legacyPages)('redirects instead of rendering a second dashboard: %s', (page) => {
    expect(existsSync(page), `${page} must still exist as a redirect`).toBe(true);
    const source = readFileSync(page, 'utf8');
    expect(source).toContain("from 'next/navigation'");
    expect(source).toContain('redirect(');
    // A redirect page must not render its own dashboard shell.
    expect(source).not.toContain('getEcommerceSiteAdmin');
    expect(source).not.toContain('PageHeader');
  });

  it('has no duplicate site-management layout left behind', () => {
    expect(existsSync(join(APP_DIR, '(dashboard)', 'cms', '[siteId]', 'layout.tsx'))).toBe(false);
    expect(existsSync(join(APP_DIR, '(dashboard)', 'ecommerce', '[siteId]', 'layout.tsx'))).toBe(false);
  });

  it('has removed the duplicate navigation components', () => {
    expect(existsSync('src/features/ecommerce/ui/cms/cms-nav.tsx')).toBe(false);
    expect(existsSync('src/features/ecommerce/ui/components/site-nav.tsx')).toBe(false);
  });

  it('keeps exactly one Storefront sites entry in the BMS navigation', () => {
    const navigation = readFileSync('src/features/auth/ui/navigation.ts', 'utf8');
    expect(navigation).not.toContain("href: '/cms'");
    const matches = navigation.match(/href: '\/ecommerce'/g) ?? [];
    expect(matches).toHaveLength(1);
  });
});

describe('site directory', () => {
  const siteList = readFileSync('src/features/ecommerce/ui/components/site-list.tsx', 'utf8');

  it('opens the site dashboard in a new tab with a proper rel policy', () => {
    expect(siteList).toContain('target="_blank"');
    expect(siteList).toContain('rel="noopener noreferrer"');
    expect(siteList).toContain('/ecommerce/site/${site.id}');
    expect(siteList).toContain('Manage site');
  });

  it('no longer links to either legacy dashboard', () => {
    expect(siteList).not.toContain('/cms/${site.id}');
    expect(siteList).not.toContain('router.push(`/ecommerce/${');
  });

  it('returns to the site directory after creating a site, never to a duplicate dashboard', () => {
    expect(siteList).toContain("router.push('/ecommerce')");
    expect(siteList).not.toMatch(/router\.push\(`\/ecommerce\/\$\{result\.data\.id\}`\)/);
  });
});

describe('store-owned settings are not duplicated', () => {
  it('shows delivery as inherited from the store, with no editable site-level delivery config', () => {
    const delivery = readFileSync(join(SITE_DASHBOARD_DIR, 'delivery', 'page.tsx'), 'utf8');
    expect(delivery).toContain('order-creation store');
    expect(delivery).toContain('getStoreDeliverySettings');
    // Read-only: no delivery-rate editing form is imported here.
    expect(delivery).not.toMatch(/Form\b/);
  });

  it('shows the effective payment source and points at the store that owns it', () => {
    const payments = readFileSync(join(SITE_DASHBOARD_DIR, 'payments', 'page.tsx'), 'utf8');
    expect(payments).toContain('getEcommerceSitePaymentOverview');
    expect(payments).toContain('Effective source');
    expect(payments).toContain("store-payments");
    // The legacy site-level form is shown only when it actually still applies.
    expect(payments).toContain('legacySiteConfigExists');
  });

  it('keeps the store payment settings as the single editable implementation', () => {
    const storePayments = join(APP_DIR, '(site)', 'ecommerce', 'site', 'store-payments', '[storeId]', 'page.tsx');
    expect(existsSync(storePayments)).toBe(true);
    const source = readFileSync(storePayments, 'utf8');
    expect(source).toContain('StorePaymentSettingsForm');
    expect(source).toContain('store.payments.manage');
  });
});
