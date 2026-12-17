import type { Metadata } from 'next';
import { PageHeader } from '@/components/shared/page-header';
import { EcommerceConfigForm, EcommerceSiteNav } from '@/features/ecommerce/components/admin';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/service';
import { requirePermission } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'Ecommerce site configuration' };

type PageContext = { params: Promise<{ siteId: string }> };

export default async function EcommerceSiteConfigPage({ params }: PageContext) {
  const user = await requirePermission('ecommerce.view', 'ecommerce.manage');
  const { siteId } = await params;
  const site = await getEcommerceSiteAdmin(user, siteId);
  const permissions = {
    canManage: user.isAdministrator || user.permissions.has('ecommerce.manage'),
    canKeys: user.isAdministrator || user.permissions.has('ecommerce.keys.manage'),
    canPlayground: user.isAdministrator || user.permissions.has('ecommerce.playground'),
    canTracking: user.isAdministrator || user.permissions.has('ecommerce.tracking.view'),
  };
  return <div className="space-y-5">
    <PageHeader title={`${site.name} · Configuration`} description="Site identity, COD and guest checkout, shipping rates, catalogue mode, Meta feed and encrypted tracking webhook settings." breadcrumbs={[{ label: 'Administration' }, { label: 'Ecommerce', href: '/ecommerce' }, { label: site.name, href: `/ecommerce/${site.id}` }, { label: 'Configuration' }]} />
    <EcommerceSiteNav site={site} {...permissions} />
    <EcommerceConfigForm site={site} />
  </div>;
}
