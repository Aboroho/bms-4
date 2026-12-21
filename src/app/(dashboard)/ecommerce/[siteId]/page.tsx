import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/shared/page-header';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { EcommerceSiteNav } from '@/features/ecommerce/ui/components//site-nav';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/server';
import { requirePermission } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'Ecommerce site' };

type PageContext = { params: Promise<{ siteId: string }> };

export default async function EcommerceSiteOverviewPage({ params }: PageContext) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  const site = await getEcommerceSiteAdmin(user, siteId);
  const canManage = user.isAdministrator || user.permissions.has('ecommerce.manage');
  const canKeys = user.isAdministrator || user.permissions.has('ecommerce.keys.manage');
  const canPlayground = user.isAdministrator || user.permissions.has('ecommerce.playground');
  const canTracking = user.isAdministrator || user.permissions.has('ecommerce.tracking.view');
  return <div className="space-y-5">
    <PageHeader title={site.name} description={`Site slug: ${site.slug}. All storefront API operations using this site’s credentials are isolated to this site.`} breadcrumbs={[{ label: 'Administration' }, { label: 'Ecommerce', href: '/ecommerce' }, { label: site.name }]} />
    <EcommerceSiteNav site={site} canManage={canManage} canKeys={canKeys} canPlayground={canPlayground} canTracking={canTracking} canAnalytics={user.isAdministrator || user.permissions.has('ecommerce.analytics.view')} />
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <Metric title="Site status"><Badge variant={site.isActive ? 'default' : 'secondary'}>{site.isActive ? 'Active' : 'Inactive'}</Badge></Metric>
      <Metric title="Catalogue mode">{site.configuration?.catalogMode === 'SELECTED' ? 'Selected products' : 'All active products'}</Metric>
      <Metric title="Availability stores">{site.stores.filter((store) => store.isActive).length}</Metric>
      <Metric title="Ecommerce orders">{site.counts.orders}</Metric>
    </div>
    <div className="grid gap-4 lg:grid-cols-2">
      <Card><CardHeader><CardTitle className="text-base">Checkout</CardTitle></CardHeader><CardContent className="space-y-2 text-sm text-muted-foreground"><p>COD: <strong className="text-foreground">{site.configuration?.codEnabled ? 'Enabled' : 'Disabled'}</strong></p><p>Guest checkout: <strong className="text-foreground">{site.configuration?.guestCheckoutEnabled ? 'Enabled' : 'Account required'}</strong></p><p>Base URL: <strong className="break-all text-foreground">{site.publicBaseUrl ?? 'Not configured'}</strong></p></CardContent></Card>
      <Card><CardHeader><CardTitle className="text-base">Quick links</CardTitle></CardHeader><CardContent className="flex flex-wrap gap-2 text-sm"><Link className="rounded-md border px-3 py-2 hover:bg-muted" href="/ecommerce/docs">API docs</Link>{canManage ? <><Link className="rounded-md border px-3 py-2 hover:bg-muted" href={`/ecommerce/${site.id}/config`}>Site configuration</Link><Link className="rounded-md border px-3 py-2 hover:bg-muted" href={site.configuration?.orderStoreId ? `/settings/delivery/${site.configuration.orderStoreId}` : '/settings/delivery'}>Store delivery rates</Link><Link className="rounded-md border px-3 py-2 hover:bg-muted" href={`/ecommerce/${site.id}/payments`}>Payment settings</Link></> : null}{user.isAdministrator || user.permissions.has('ecommerce.analytics.view') ? <Link className="rounded-md border px-3 py-2 hover:bg-muted" href={`/ecommerce/${site.id}/analytics`}>Analytics</Link> : null}{canKeys ? <Link className="rounded-md border px-3 py-2 hover:bg-muted" href={`/ecommerce/${site.id}/keys`}>Manage API keys</Link> : null}{canPlayground ? <Link className="rounded-md border px-3 py-2 hover:bg-muted" href={`/ecommerce/${site.id}/playground`}>Open playground</Link> : null}</CardContent></Card>
    </div>
  </div>;
}

function Metric({ title, children }: { title: string; children: React.ReactNode }) {
  return <Card><CardHeader className="pb-2"><CardTitle className="text-xs font-medium text-muted-foreground">{title}</CardTitle></CardHeader><CardContent className="text-lg font-semibold">{children}</CardContent></Card>;
}
