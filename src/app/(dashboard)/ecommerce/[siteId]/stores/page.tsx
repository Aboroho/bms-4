import type { Metadata } from 'next';
import { PageHeader } from '@/components/shared/page-header';
import { EcommerceSiteNav } from '@/features/ecommerce/ui/components//site-nav';
import { EcommerceStoresForm } from '@/features/ecommerce/ui/components//site-settings-forms';
import { getEcommerceSiteAdmin, listEcommerceStoreOptions } from '@/features/ecommerce/server';
import { requirePermission } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'Ecommerce site stores' };

type PageContext = { params: Promise<{ siteId: string }> };

export default async function EcommerceSiteStoresPage({ params }: PageContext) {
  const user = await requirePermission('ecommerce.view', 'ecommerce.manage');
  const { siteId } = await params;
  const [site, options] = await Promise.all([getEcommerceSiteAdmin(user, siteId), listEcommerceStoreOptions(user)]);
  return <div className="space-y-5">
    <PageHeader title={`${site.name} · Stores`} description="Choose active stores whose Available stock contributes to the storefront aggregate. Orders use the single configured order-creation store." breadcrumbs={[{ label: 'Administration' }, { label: 'Ecommerce', href: '/ecommerce' }, { label: site.name, href: `/ecommerce/${site.id}` }, { label: 'Stores' }]} />
    <EcommerceSiteNav site={site} canManage={user.isAdministrator || user.permissions.has('ecommerce.manage')} canKeys={user.isAdministrator || user.permissions.has('ecommerce.keys.manage')} canPlayground={user.isAdministrator || user.permissions.has('ecommerce.playground')} canTracking={user.isAdministrator || user.permissions.has('ecommerce.tracking.view')} canAnalytics={user.isAdministrator || user.permissions.has('ecommerce.analytics.view')} />
    <EcommerceStoresForm siteId={site.id} stores={site.stores} options={options} />
  </div>;
}
