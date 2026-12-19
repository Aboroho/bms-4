import type { Metadata } from 'next';
import { PageHeader } from '@/components/shared/page-header';
import { EcommerceSiteNav } from '@/features/ecommerce/ui/components//site-nav';
import { EcommerceTrackingAdmin, EcommerceTrackingLogs } from '@/features/ecommerce/ui/components//tracking';
import { getEcommerceSiteAdmin, listEcommerceTrackingLogs } from '@/features/ecommerce/server';
import { getEcommerceTrackingSettings, listEcommerceTrackingEventLogs } from '@/features/ecommerce/server';
import { requirePermission } from '@/lib/auth/session';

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
  const canManage = user.isAdministrator || user.permissions.has('ecommerce.manage');
  const canRetry = user.isAdministrator || user.permissions.has('ecommerce.tracking.retry');
  return <div className="space-y-5">
    <PageHeader title={`${site.name} · Tracking`} description="Configure Meta, Google and TikTok server events, test mappings, and review site-scoped delivery logs." breadcrumbs={[{ label: 'Administration' }, { label: 'Ecommerce', href: '/ecommerce' }, { label: site.name, href: `/ecommerce/${site.id}` }, { label: 'Tracking' }]} />
    <EcommerceSiteNav site={site} canManage={canManage} canKeys={user.isAdministrator || user.permissions.has('ecommerce.keys.manage')} canPlayground={user.isAdministrator || user.permissions.has('ecommerce.playground')} canTracking={true} canAnalytics={user.isAdministrator || user.permissions.has('ecommerce.analytics.view')} />
    <EcommerceTrackingAdmin siteId={site.id} settings={settings} events={events} canManage={canManage} canRetry={canRetry} />
    <EcommerceTrackingLogs siteId={site.id} logs={logs} canRetry={canRetry} />
  </div>;
}
