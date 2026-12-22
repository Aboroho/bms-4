import type { Metadata } from 'next';
import { PageHeader } from '@/components/shared/page-header';
import { EcommerceSiteNav } from '@/features/ecommerce/ui/components//site-nav';
import { EcommerceStoresForm } from '@/features/ecommerce/ui/components//site-settings-forms';
import { getEcommerceSiteAdmin, listEcommerceStoreOptions } from '@/features/ecommerce/server';
import { can, requirePermission } from '@/lib/auth/authorize';


export const metadata: Metadata = { title: 'Ecommerce site stores' };

type PageContext = { params: Promise<{ siteId: string }> };

export default async function EcommerceSiteStoresPage({ params }: PageContext) {
  const user = await requirePermission('ecommerce.view', 'ecommerce.manage');
  const { siteId } = await params;
  const [site, options] = await Promise.all([getEcommerceSiteAdmin(user, siteId), listEcommerceStoreOptions(user)]);
  return <div className="space-y-5">
    <PageHeader title={`${site.name} · Stores`} description="Choose active stores whose Available stock contributes to the storefront aggregate. Orders use the single configured order-creation store." breadcrumbs={[{ label: 'Administration' }, { label: 'Ecommerce', href: '/ecommerce' }, { label: site.name, href: `/ecommerce/${site.id}` }, { label: 'Stores' }]} />
    <EcommerceSiteNav site={site} canManage={user.isSuperAdmin || can(user, 'ecommerce.manage')} canKeys={user.isSuperAdmin || can(user, 'ecommerce.keys.manage')} canPlayground={user.isSuperAdmin || can(user, 'ecommerce.playground')} canTracking={user.isSuperAdmin || can(user, 'ecommerce.tracking.view')} canAnalytics={user.isSuperAdmin || can(user, 'ecommerce.analytics.view')} />
    <EcommerceStoresForm siteId={site.id} stores={site.stores} options={options} />
  </div>;
}
