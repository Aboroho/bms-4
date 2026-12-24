/**
 * The navigation of the consolidated Ecommerce site dashboard.
 *
 * Exactly fourteen dedicated pages. Closely related submodules are grouped as
 * tabs *inside* their page rather than as separate navigation entries:
 *
 * - Content      → Pages, Banners
 * - Integrations → API credentials, API documentation
 * - Tracking     → Configuration, Event logs
 *
 * Nothing here duplicates a setting owned by a store: delivery and payment
 * configuration are shown with their effective source and are edited on the
 * store that owns them.
 */

export type EcommerceSiteNavItem = {
  /** Path segment below `/ecommerce/site/[siteId]`; empty string is Overview. */
  segment: string;
  label: string;
  description: string;
  icon: string;
};

export const ECOMMERCE_SITE_NAV: EcommerceSiteNavItem[] = [
  { segment: '', label: 'Overview', description: 'Status, checklist and recent activity for this site.', icon: 'layout-dashboard' },
  { segment: 'general', label: 'General', description: 'Identity, storefront URL, behaviour and guest checkout.', icon: 'settings' },
  { segment: 'catalogue', label: 'Catalogue', description: 'Which products are published on this site.', icon: 'package' },
  { segment: 'stores', label: 'Stores & inventory', description: 'Associated stores and the order-creation store.', icon: 'store' },
  { segment: 'delivery', label: 'Delivery', description: 'The delivery rates this site inherits from its store.', icon: 'truck' },
  { segment: 'payments', label: 'Payments', description: 'The payment methods and gateways this site can offer.', icon: 'credit-card' },
  { segment: 'content', label: 'Content', description: 'Pages and banners for the storefront.', icon: 'file-text' },
  { segment: 'seo', label: 'SEO', description: 'Meta defaults and sitemap behaviour.', icon: 'search' },
  { segment: 'reviews', label: 'Reviews', description: 'Moderate customer reviews for this site.', icon: 'star' },
  { segment: 'customers', label: 'Customers', description: 'Customer accounts registered on this site.', icon: 'users' },
  { segment: 'integrations', label: 'Integrations', description: 'API credentials, feed token and documentation.', icon: 'plug' },
  { segment: 'tracking', label: 'Tracking', description: 'Analytics providers, browser key and event logs.', icon: 'activity' },
  { segment: 'analytics', label: 'Analytics', description: 'Sessions and conversion activity for this site.', icon: 'bar-chart' },
  { segment: 'playground', label: 'API Playground', description: 'Send real API requests against this site.', icon: 'terminal' },
];

/** Submodule tabs shown inside a page rather than in the sidebar. */
export const ECOMMERCE_SITE_TABS: Record<string, Array<{ id: string; label: string }>> = {
  content: [{ id: 'pages', label: 'Pages' }, { id: 'banners', label: 'Banners' }],
  integrations: [{ id: 'credentials', label: 'API credentials' }, { id: 'documentation', label: 'API documentation' }],
  tracking: [{ id: 'configuration', label: 'Configuration' }, { id: 'logs', label: 'Event logs' }],
};

export function ecommerceSiteHref(siteId: string, segment: string) {
  return segment ? `/ecommerce/site/${siteId}/${segment}` : `/ecommerce/site/${siteId}`;
}
