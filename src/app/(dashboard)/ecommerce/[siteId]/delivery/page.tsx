import type { Metadata } from 'next';
import { PageHeader } from '@/components/shared/page-header';
import { EcommerceDeliverySettingsForm } from '@/features/ecommerce/ui/components//site-settings-forms';
import { EcommerceSiteNav } from '@/features/ecommerce/ui/components//site-nav';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/server';
import { requirePermission } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'Ecommerce delivery settings' };

type PageContext = { params: Promise<{ siteId: string }> };

export default async function EcommerceSiteDeliveryPage({ params }: PageContext) {
  const user = await requirePermission('ecommerce.view', 'ecommerce.manage');
  const { siteId } = await params;
  const site = await getEcommerceSiteAdmin(user, siteId);
  return <div className="space-y-5">
    <PageHeader title={`${site.name} · Delivery`} description="Set server-calculated Bangladesh district delivery charges, default rates and free-delivery thresholds for this storefront." breadcrumbs={[{ label: 'Administration' }, { label: 'Ecommerce', href: '/ecommerce' }, { label: site.name, href: `/ecommerce/${site.id}` }, { label: 'Delivery' }]} />
    <EcommerceSiteNav site={site} canManage={true} canKeys={user.isAdministrator || user.permissions.has('ecommerce.keys.manage')} canPlayground={user.isAdministrator || user.permissions.has('ecommerce.playground')} canTracking={user.isAdministrator || user.permissions.has('ecommerce.tracking.view')} canAnalytics={user.isAdministrator || user.permissions.has('ecommerce.analytics.view')} />
    <EcommerceDeliverySettingsForm site={site} />
  </div>;
}
