import type { Metadata } from 'next';
import { PageHeader } from '@/components/shared/page-header';
import { EcommerceConfigForm } from '@/features/ecommerce/ui/components//site-settings-forms';
import { EcommerceSiteNav } from '@/features/ecommerce/ui/components//site-nav';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/server';
import { can, requirePermission } from '@/lib/auth/authorize';


export const metadata: Metadata = { title: 'Ecommerce site configuration' };

type PageContext = { params: Promise<{ siteId: string }> };

export default async function EcommerceSiteConfigPage({ params }: PageContext) {
  const user = await requirePermission('ecommerce.view', 'ecommerce.manage');
  const { siteId } = await params;
  const site = await getEcommerceSiteAdmin(user, siteId);
  const permissions = {
    canManage: user.isSuperAdmin || can(user, 'ecommerce.manage'),
    canKeys: user.isSuperAdmin || can(user, 'ecommerce.keys.manage'),
    canPlayground: user.isSuperAdmin || can(user, 'ecommerce.playground'),
    canTracking: user.isSuperAdmin || can(user, 'ecommerce.tracking.view'),
    canAnalytics: user.isSuperAdmin || can(user, 'ecommerce.analytics.view'),
  };
  return <div className="space-y-5">
    <PageHeader title={`${site.name} · Configuration`} description="Site identity, order policy, catalogue mode, Meta feed and encrypted tracking webhook settings. Delivery rates belong to the connected order store and are managed under Settings → Delivery." breadcrumbs={[{ label: 'Administration' }, { label: 'Ecommerce', href: '/ecommerce' }, { label: site.name, href: `/ecommerce/${site.id}` }, { label: 'Configuration' }]} />
    <EcommerceSiteNav site={site} {...permissions} />
    <EcommerceConfigForm site={site} />
  </div>;
}
