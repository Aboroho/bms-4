import type { Metadata } from 'next';
import { PageHeader } from '@/components/shared/page-header';
import { EcommerceSiteNav, EcommerceTrackingLogs } from '@/features/ecommerce/components/admin';
import { getEcommerceSiteAdmin, listEcommerceTrackingLogs } from '@/features/ecommerce/service';
import { requirePermission } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'Ecommerce tracking deliveries' };

type PageContext = { params: Promise<{ siteId: string }> };

export default async function EcommerceSiteTrackingPage({ params }: PageContext) {
  const user = await requirePermission('ecommerce.view', 'ecommerce.tracking.view');
  const { siteId } = await params;
  const [site, logs] = await Promise.all([getEcommerceSiteAdmin(user, siteId), listEcommerceTrackingLogs(user, siteId)]);
  return <div className="space-y-5">
    <PageHeader title={`${site.name} · Tracking`} description="Site-specific order event delivery attempts, sanitized error summaries and manual retry controls." breadcrumbs={[{ label: 'Administration' }, { label: 'Ecommerce', href: '/ecommerce' }, { label: site.name, href: `/ecommerce/${site.id}` }, { label: 'Tracking' }]} />
    <EcommerceSiteNav site={site} canManage={user.isAdministrator || user.permissions.has('ecommerce.manage')} canKeys={user.isAdministrator || user.permissions.has('ecommerce.keys.manage')} canPlayground={user.isAdministrator || user.permissions.has('ecommerce.playground')} canTracking={true} />
    <EcommerceTrackingLogs siteId={site.id} logs={logs} canRetry={user.isAdministrator || user.permissions.has('ecommerce.tracking.retry')} />
  </div>;
}
