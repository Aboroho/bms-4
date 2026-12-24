import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { getEcommerceSiteAdmin, getEcommerceSiteAnalytics } from '@/features/ecommerce/server';
import { SitePageHeader } from '@/features/ecommerce/ui/site-dashboard/site-page-header';
import { requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Ecommerce site · Analytics' };

/**
 * Analytics for one site. Figures exclude test orders created by the playground
 * and by test credentials, and are computed from this site's own orders and
 * visitor sessions only — never from another site's data.
 */
export default async function SiteAnalyticsPage({ params, searchParams }: { params: Promise<{ siteId: string }>; searchParams: Promise<{ days?: string }> }) {
  const user = await requirePermission('ecommerce.view', 'ecommerce.analytics.view');
  const { siteId } = await params;
  const query = await searchParams;
  const days = query.days === '90' ? 90 : query.days === '7' ? 7 : 30;
  const [site, analytics] = await Promise.all([
    getEcommerceSiteAdmin(user, siteId),
    getEcommerceSiteAnalytics(user, siteId, days),
  ]);
  const paymentStates = Object.entries(analytics.payments) as Array<[string, number]>;

  return <div>
    <SitePageHeader
      title="Analytics"
      description={`Orders, collections and product performance for ${site.name} over the last ${analytics.range.days} days.`}
      actions={<nav aria-label="Period" className="flex gap-2 text-sm">{[7, 30, 90].map((value) => <Link key={value} href={`/ecommerce/site/${site.id}/analytics?days=${value}`} aria-current={days === value ? 'page' : undefined} className={`rounded-md border px-3 py-1.5 ${days === value ? 'bg-muted font-medium' : 'hover:bg-muted'}`}>{value} days</Link>)}</nav>}
    />
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric title="Orders">{analytics.orders.count}</Metric>
        <Metric title="Order value (BDT)">{analytics.orders.orderValue}</Metric>
        <Metric title="Collected (BDT)">{analytics.orders.collected}</Metric>
        <Metric title="Cancelled">{analytics.orders.cancelled}</Metric>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric title="Paid at order (BDT)">{analytics.orders.paidAtOrder}</Metric>
        <Metric title="Live visitor sessions">{analytics.visitors.liveSessions}</Metric>
        <Metric title="Visitor sessions today">{analytics.visitors.sessionsToday}</Metric>
        <Metric title="Site orders (all time)">{site.counts.orders}</Metric>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="text-base">Payment states</CardTitle></CardHeader>
          <CardContent>{paymentStates.length ? <div className="space-y-2">{paymentStates.map(([status, count]) => <div key={status} className="flex items-center justify-between rounded-md border px-3 py-2 text-sm"><span>{status}</span><Badge variant="secondary">{count}</Badge></div>)}</div> : <p className="text-sm text-muted-foreground">No non-test orders in this period.</p>}</CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-base">Top products by order value</CardTitle></CardHeader>
          <CardContent>{analytics.topProducts.length ? <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="border-b text-xs text-muted-foreground"><th className="py-2 pr-3">Product</th><th className="py-2 pr-3">SKU</th><th className="py-2 pr-3 text-right">Qty</th><th className="py-2 text-right">Line value (BDT)</th></tr></thead><tbody>{analytics.topProducts.map((product) => <tr key={`${product.sku}-${product.title}`} className="border-b last:border-0"><td className="py-2 pr-3 font-medium">{product.title}</td><td className="py-2 pr-3"><code className="text-xs">{product.sku}</code></td><td className="py-2 pr-3 text-right">{product.quantity}</td><td className="py-2 text-right">{product.orderValue}</td></tr>)}</tbody></table></div> : <p className="text-sm text-muted-foreground">No product lines in this period.</p>}</CardContent>
        </Card>
      </div>
      <p className="text-xs text-muted-foreground">Orders created with a temporary test credential or through the API playground are excluded from these figures, but they are real orders in the order-creation store — the playground page states exactly what test credentials do and do not isolate.</p>
    </div>
  </div>;
}

function Metric({ title, children }: { title: string; children: React.ReactNode }) {
  return <Card><CardHeader className="pb-2"><CardTitle className="text-xs font-medium text-muted-foreground">{title}</CardTitle></CardHeader><CardContent className="text-lg font-semibold">{children}</CardContent></Card>;
}
