import type { Metadata } from 'next';
import { PageHeader } from '@/components/shared/page-header';
import { EcommerceSiteNav } from '@/features/ecommerce/ui/components//site-nav';
import { EcommerceTrackingAdmin, EcommerceTrackingLogs } from '@/features/ecommerce/ui/components//tracking';
import { getEcommerceSiteAdmin, listEcommerceTrackingLogs } from '@/features/ecommerce/server';
import { getEcommerceTrackingSettings, listEcommerceTrackingEventLogs } from '@/features/ecommerce/server';
import { can, requirePermission } from '@/lib/auth/authorize';


export const metadata: Metadata = { title: 'Ecommerce tracking configuration and logs' };

type PageContext = { params: Promise<{ siteId: string }> };

export default async function EcommerceSiteTrackingPage({ params }: PageContext) {
  const user = await requirePermission('ecommerce.view', 'ecommerce.tracking.view');
  const { siteId } = await params;
  const [site, logs, settings, events] = await Promise.all([
    getEcommerceSiteAdmin(user, siteId),
    listEcommerceTrackingLogs(user, siteId),
    getEcommerceTrackingSettings(user, siteId),
    listEcommerceTrackingEventLogs(user, siteId),
  ]);
  const canManage = user.isSuperAdmin || can(user, 'ecommerce.manage');
  const canRetry = user.isSuperAdmin || can(user, 'ecommerce.tracking.retry');
  return <div className="space-y-5">
    <PageHeader title={`${site.name} · Tracking`} description="Configure Meta, Google and TikTok server events, test mappings, and review site-scoped delivery logs." breadcrumbs={[{ label: 'Administration' }, { label: 'Ecommerce', href: '/ecommerce' }, { label: site.name, href: `/ecommerce/${site.id}` }, { label: 'Tracking' }]} />
    <EcommerceSiteNav site={site} canManage={canManage} canKeys={user.isSuperAdmin || can(user, 'ecommerce.keys.manage')} canPlayground={user.isSuperAdmin || can(user, 'ecommerce.playground')} canTracking={true} canAnalytics={user.isSuperAdmin || can(user, 'ecommerce.analytics.view')} />
    <EcommerceTrackingAdmin siteId={site.id} settings={settings} events={events} canManage={canManage} canRetry={canRetry} />
    <EcommerceTrackingLogs siteId={site.id} logs={logs} canRetry={canRetry} />
  </div>;
}
