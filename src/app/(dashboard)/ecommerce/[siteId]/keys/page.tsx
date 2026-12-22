import type { Metadata } from 'next';
import { PageHeader } from '@/components/shared/page-header';
import { EcommerceCredentialsPanel } from '@/features/ecommerce/ui/components//credentials-panel';
import { EcommerceSiteNav } from '@/features/ecommerce/ui/components//site-nav';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/server';
import { can, requirePermission } from '@/lib/auth/authorize';


export const metadata: Metadata = { title: 'Ecommerce API credentials' };

type PageContext = { params: Promise<{ siteId: string }> };

export default async function EcommerceSiteKeysPage({ params }: PageContext) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  const site = await getEcommerceSiteAdmin(user, siteId);
  const canManage = user.isSuperAdmin || can(user, 'ecommerce.keys.manage');
  return <div className="space-y-5">
    <PageHeader title={`${site.name} · API keys`} description="Credentials are site-bound, hash-stored, scope-limited and revocable. Live secrets are shown once only; the test playground keeps its test key server-side." breadcrumbs={[{ label: 'Administration' }, { label: 'Ecommerce', href: '/ecommerce' }, { label: site.name, href: `/ecommerce/${site.id}` }, { label: 'API keys' }]} />
    <EcommerceSiteNav site={site} canManage={user.isSuperAdmin || can(user, 'ecommerce.manage')} canKeys={canManage} canPlayground={user.isSuperAdmin || can(user, 'ecommerce.playground')} canTracking={user.isSuperAdmin || can(user, 'ecommerce.tracking.view')} canAnalytics={user.isSuperAdmin || can(user, 'ecommerce.analytics.view')} />
    <EcommerceCredentialsPanel siteId={site.id} credentials={site.credentials} canManage={canManage} />
  </div>;
}
