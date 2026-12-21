import type { Metadata } from 'next';
import { PageHeader } from '@/components/shared/page-header';
import { EcommerceConfigForm } from '@/features/ecommerce/ui/components//site-settings-forms';
import { EcommerceSiteNav } from '@/features/ecommerce/ui/components//site-nav';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/server';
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
    canAnalytics: user.isAdministrator || user.permissions.has('ecommerce.analytics.view'),
  };
  return <div className="space-y-5">
    <PageHeader title={`${site.name} · Configuration`} description="Site identity, order policy, catalogue mode, Meta feed and encrypted tracking webhook settings. Delivery rates belong to the connected order store and are managed under Settings → Delivery." breadcrumbs={[{ label: 'Administration' }, { label: 'Ecommerce', href: '/ecommerce' }, { label: site.name, href: `/ecommerce/${site.id}` }, { label: 'Configuration' }]} />
    <EcommerceSiteNav site={site} {...permissions} />
    <EcommerceConfigForm site={site} />
  </div>;
}
