import type { Metadata } from 'next';
import Link from 'next/link';
import { EcommerceTrackingAdmin, EcommerceTrackingLogs } from '@/features/ecommerce/ui/components/tracking';
import { getEcommerceSiteAdmin, getEcommerceTrackingSettings, listEcommerceTrackingEventLogs, listEcommerceTrackingLogs } from '@/features/ecommerce/server';
import { SitePageHeader } from '@/features/ecommerce/ui/site-dashboard/site-page-header';
import { ECOMMERCE_SITE_TABS, ecommerceSiteHref } from '@/features/ecommerce/ui/site-dashboard/site-nav-config';
import { can, requirePermission } from '@/lib/auth/authorize';
import { searchParamsRecordToURLSearchParams, setQueryParam, urlWithQuery } from '@/lib/url-params';

export const metadata: Metadata = { title: 'Ecommerce site · Tracking' };

/**
 * Tracking: provider configuration and the delivery logs are two tabs of one
 * page. Provider secrets stay server-side and are never returned to a browser.
 */
export default async function SiteTrackingPage({ params, searchParams }: { params: Promise<{ siteId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('ecommerce.view', 'ecommerce.tracking.view');
  const { siteId } = await params;
  const query = await searchParams;
  const [site, logs, settings, events] = await Promise.all([
    getEcommerceSiteAdmin(user, siteId),
    listEcommerceTrackingLogs(user, siteId),
    getEcommerceTrackingSettings(user, siteId),
    listEcommerceTrackingEventLogs(user, siteId),
  ]);
  const canManage = user.isSuperAdmin || can(user, 'ecommerce.manage');
  const canRetry = user.isSuperAdmin || can(user, 'ecommerce.tracking.retry');
  const tabs = ECOMMERCE_SITE_TABS.tracking;
  const active = query.tab === 'logs' ? 'logs' : 'configuration';
  const base = `/ecommerce/site/${site.id}/tracking`;
  // Tab hrefs keep every other query parameter and REPLACE the history entry:
  // this is view state of one page, not navigation between pages.
  const tabHref = (id: string) => urlWithQuery(base, setQueryParam(searchParamsRecordToURLSearchParams(query), 'tab', id));

  return <div>
    <SitePageHeader
      title="Tracking"
      description="Meta, Google and TikTok event delivery for this site, plus the browser tracking key and the delivery logs."
      actions={<Link className="rounded-md border px-3 py-2 text-sm hover:bg-muted" href={ecommerceSiteHref(site.id, 'integrations/manage')}>How to configure tracking</Link>}
    />
    <nav aria-label="Tracking sections" className="mb-4 flex flex-wrap gap-2 text-sm">
      {tabs.map((tab) => <Link key={tab.id} href={tabHref(tab.id)} replace scroll={false} aria-current={active === tab.id ? 'page' : undefined} className={`rounded-md border px-3 py-1.5 ${active === tab.id ? 'bg-muted font-medium' : 'hover:bg-muted'}`}>{tab.label}</Link>)}
    </nav>
    {active === 'configuration' ? <div className="space-y-4">
      <EcommerceTrackingAdmin siteId={site.id} settings={settings} events={events} canManage={canManage} canRetry={canRetry} />
      <p className="rounded-lg border bg-muted/40 p-3 text-xs text-muted-foreground">Provider access tokens and API secrets are encrypted at rest and are never returned to the browser or to the storefront — only the public pixel and measurement identifiers are. Purchase events for real orders are enqueued server-side by BMS; a browser using the public tracking key can never report a purchase, and its events must come from the configured storefront URL.</p>
    </div> : <EcommerceTrackingLogs siteId={site.id} logs={logs} canRetry={canRetry} />}
  </div>;
}
