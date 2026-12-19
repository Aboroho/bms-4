import type { Metadata } from 'next';
import { PageHeader } from '@/components/shared/page-header';
import { EcommercePlayground } from '@/features/ecommerce/ui/components//playground';
import { EcommerceSiteNav } from '@/features/ecommerce/ui/components//site-nav';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/server';
import { requirePermission } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'Ecommerce API playground' };

type PageContext = { params: Promise<{ siteId: string }> };

export default async function EcommerceSitePlaygroundPage({ params }: PageContext) {
  const user = await requirePermission('ecommerce.view', 'ecommerce.playground');
  const { siteId } = await params;
  const site = await getEcommerceSiteAdmin(user, siteId);
  return <div className="space-y-5">
    <PageHeader title={`${site.name} · API playground`} description="Real versioned API route requests. The site test credential and customer token are held server-side; writes require confirmation and test orders are marked." breadcrumbs={[{ label: 'Administration' }, { label: 'Ecommerce', href: '/ecommerce' }, { label: site.name, href: `/ecommerce/${site.id}` }, { label: 'Playground' }]} />
    <EcommerceSiteNav site={site} canManage={user.isAdministrator || user.permissions.has('ecommerce.manage')} canKeys={user.isAdministrator || user.permissions.has('ecommerce.keys.manage')} canPlayground={true} canTracking={user.isAdministrator || user.permissions.has('ecommerce.tracking.view')} canAnalytics={user.isAdministrator || user.permissions.has('ecommerce.analytics.view')} />
    <EcommercePlayground siteId={site.id} />
  </div>;
}
