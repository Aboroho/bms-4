import type { Metadata } from 'next';
import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/server';
import { requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Ecommerce CMS · Overview' };

type PageContext = { params: Promise<{ siteId: string }> };

/** CMS overview for one site (§2). */
export default async function CmsOverviewPage({ params }: PageContext) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  const site = await getEcommerceSiteAdmin(user, siteId);
  const orderStore = site.stores.find((store) => store.isOrderStore) ?? null;
  const base = `/cms/${site.id}`;
  return <div className="space-y-5">
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <Metric title="Site status"><Badge variant={site.isActive ? 'default' : 'secondary'}>{site.isActive ? 'Active' : 'Inactive'}</Badge></Metric>
      <Metric title="Order-creation store">{orderStore ? `${orderStore.name} (${orderStore.code})` : 'Not configured — orders blocked'}</Metric>
      <Metric title="Associated stock stores">{site.stores.filter((store) => store.isActive).length}</Metric>
      <Metric title="Ecommerce orders">{site.counts.orders}</Metric>
    </div>
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader><CardTitle className="text-base">How stock works on this storefront</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <p>Public availability is the aggregated sellable <strong className="text-foreground">Available</strong> bucket across this site’s associated stores. Booked, Incoming Transit and Damaged stock never count and are never shown to customers.</p>
          <p>If the order store can fulfil everything, the order follows the normal workflow. If it is short but the associated stores can cover the line, the order is still created in the order store with the existing internal <strong className="text-foreground">Store transfer requested</strong> label — customers simply see “Order processing”. If stock is short everywhere, the customer order is a <strong className="text-foreground">Pre-order</strong> with your configured message.</p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="text-base">Quick links</CardTitle></CardHeader>
        <CardContent className="flex flex-wrap gap-2 text-sm">
          <Link className="rounded-md border px-3 py-2 hover:bg-muted" href={`${base}/general`}>Identity & messaging</Link>
          <Link className="rounded-md border px-3 py-2 hover:bg-muted" href={`${base}/stores`}>Stores & inventory</Link>
          <Link className="rounded-md border px-3 py-2 hover:bg-muted" href={`${base}/delivery`}>Delivery (store-scoped)</Link>
          <Link className="rounded-md border px-3 py-2 hover:bg-muted" href={`${base}/payments`}>Payments (store-scoped)</Link>
          <Link className="rounded-md border px-3 py-2 hover:bg-muted" href={`${base}/content`}>Pages & banners</Link>
          <Link className="rounded-md border px-3 py-2 hover:bg-muted" href={`${base}/reviews`}>Review moderation</Link>
          <Link className="rounded-md border px-3 py-2 hover:bg-muted" href={`${base}/api`}>API credentials</Link>
        </CardContent>
      </Card>
    </div>
  </div>;
}

function Metric({ title, children }: { title: string; children: React.ReactNode }) {
  return <Card><CardHeader className="pb-2"><CardTitle className="text-xs font-medium text-muted-foreground">{title}</CardTitle></CardHeader><CardContent className="text-lg font-semibold">{children}</CardContent></Card>;
}
