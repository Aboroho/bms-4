import type { Metadata } from 'next';
import { PageHeader } from '@/components/shared/page-header';
import { EcommerceCatalogForm } from '@/features/ecommerce/ui/components//site-settings-forms';
import { EcommerceSiteNav } from '@/features/ecommerce/ui/components//site-nav';
import { getEcommerceSiteAdmin, listEcommerceProductOptions } from '@/features/ecommerce/server';
import { can, requirePermission } from '@/lib/auth/authorize';


export const metadata: Metadata = { title: 'Ecommerce site catalogue' };

type PageContext = { params: Promise<{ siteId: string }> };

export default async function EcommerceSiteCatalogPage({ params }: PageContext) {
  const user = await requirePermission('ecommerce.view', 'ecommerce.manage');
  const { siteId } = await params;
  const [site, products] = await Promise.all([getEcommerceSiteAdmin(user, siteId), listEcommerceProductOptions(user, siteId)]);
  return <div className="space-y-5">
    <PageHeader title={`${site.name} · Catalogue`} description="Select which active products and stock items this site can show and accept in checkout. Site overrides never change the master catalogue." breadcrumbs={[{ label: 'Administration' }, { label: 'Ecommerce', href: '/ecommerce' }, { label: site.name, href: `/ecommerce/${site.id}` }, { label: 'Catalogue' }]} />
    <EcommerceSiteNav site={site} canManage={user.isSuperAdmin || can(user, 'ecommerce.manage')} canKeys={user.isSuperAdmin || can(user, 'ecommerce.keys.manage')} canPlayground={user.isSuperAdmin || can(user, 'ecommerce.playground')} canTracking={user.isSuperAdmin || can(user, 'ecommerce.tracking.view')} canAnalytics={user.isSuperAdmin || can(user, 'ecommerce.analytics.view')} />
    <EcommerceCatalogForm siteId={site.id} products={products} catalogMode={site.configuration?.catalogMode ?? 'ALL_ACTIVE'} />
  </div>;
}
