import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/shared/page-header';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EcommerceSiteNav } from '@/features/ecommerce/ui/components//admin';
import { getEcommerceSiteAnalytics } from '@/features/ecommerce/application/queries/analytics';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/service';
import { requirePermission } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'Ecommerce site analytics' };

type PageContext = {
  params: Promise<{ siteId: string }>;
  searchParams: Promise<{ days?: string }>;
};

export default async function EcommerceSiteAnalyticsPage({ params, searchParams }: PageContext) {
  const user = await requirePermission('ecommerce.view', 'ecommerce.analytics.view');
  const [{ siteId }, query] = await Promise.all([params, searchParams]);
  const requestedDays = Number(query.days ?? 30);
  const days = Number.isInteger(requestedDays) && requestedDays > 0 ? Math.min(requestedDays, 90) : 30;
  const [site, analytics] = await Promise.all([
    getEcommerceSiteAdmin(user, siteId),
    getEcommerceSiteAnalytics(user, siteId, days),
  ]);
  const paymentStates = Object.entries(analytics.payments).sort(([left], [right]) => left.localeCompare(right));
  const canManage = user.isAdministrator || user.permissions.has('ecommerce.manage');
  return <div className="space-y-5">
    <PageHeader title={`${site.name} · Analytics`} description="Site-scoped Ecommerce order totals, payment states, top products and privacy-minimized live sessions from stored application data." breadcrumbs={[{ label: 'Administration' }, { label: 'Ecommerce', href: '/ecommerce' }, { label: site.name, href: `/ecommerce/${site.id}` }, { label: 'Analytics' }]} actions={<div className="flex gap-2">{[7, 30, 90].map((range) => <Link key={range} href={`/ecommerce/${site.id}/analytics?days=${range}`} className={`rounded-md border px-3 py-2 text-sm ${days === range ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}>{range} days</Link>)}</div>} />
    <EcommerceSiteNav site={site} canManage={canManage} canKeys={user.isAdministrator || user.permissions.has('ecommerce.keys.manage')} canPlayground={user.isAdministrator || user.permissions.has('ecommerce.playground')} canTracking={user.isAdministrator || user.permissions.has('ecommerce.tracking.view')} canAnalytics={true} />
    <p className="text-xs text-muted-foreground">Range: {new Date(analytics.range.from).toLocaleDateString()} – {new Date(analytics.range.to).toLocaleDateString()}. Test/playground orders are excluded. Figures reflect actual persisted BMS order and payment records; visitor counts are session-based, not a third-party estimate.</p>
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
      <Metric title="Orders">{analytics.orders.count}</Metric>
      <Metric title="Cancelled">{analytics.orders.cancelled}</Metric>
      <Metric title="Order value (BDT)">{analytics.orders.orderValue}</Metric>
      <Metric title="Paid at order (BDT)">{analytics.orders.paidAtOrder}</Metric>
      <Metric title="Collected (BDT)">{analytics.orders.collected}</Metric>
    </div>
    <div className="grid gap-4 lg:grid-cols-2">
      <Card><CardHeader><CardTitle className="text-base">Live storefront sessions</CardTitle></CardHeader><CardContent className="space-y-3"><div className="flex flex-wrap gap-2"><Badge variant="outline">{analytics.visitors.liveSessions} active in the last five minutes</Badge><Badge variant="outline">{analytics.visitors.sessionsToday} sessions today (UTC)</Badge></div><p className="text-xs leading-relaxed text-muted-foreground">Random browser-session identifiers are kept in session storage and SHA-256 hashed in the database. Raw identifiers, IP addresses, user-agent strings and full page URLs are not retained. Tracking must be initialized only after the storefront’s consent decision.</p></CardContent></Card>
      <Card><CardHeader><CardTitle className="text-base">Payment states</CardTitle></CardHeader><CardContent>{paymentStates.length ? <div className="space-y-2">{paymentStates.map(([status, count]) => <div key={status} className="flex items-center justify-between rounded-md border px-3 py-2 text-sm"><span>{status}</span><Badge variant="secondary">{count}</Badge></div>)}</div> : <p className="text-sm text-muted-foreground">No non-test orders in this period.</p>}</CardContent></Card>
    </div>
    <Card><CardHeader><CardTitle className="text-base">Top products by order value</CardTitle></CardHeader><CardContent>{analytics.topProducts.length ? <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="border-b text-xs text-muted-foreground"><th className="py-2 pr-3">Product</th><th className="py-2 pr-3">SKU</th><th className="py-2 pr-3 text-right">Qty</th><th className="py-2 text-right">Line value (BDT)</th></tr></thead><tbody>{analytics.topProducts.map((product) => <tr key={`${product.sku}-${product.title}`} className="border-b last:border-0"><td className="py-2 pr-3 font-medium">{product.title}</td><td className="py-2 pr-3"><code className="text-xs">{product.sku}</code></td><td className="py-2 pr-3 text-right">{product.quantity}</td><td className="py-2 text-right">{product.orderValue}</td></tr>)}</tbody></table></div> : <p className="text-sm text-muted-foreground">No product lines in this period.</p>}</CardContent></Card>
  </div>;
}

function Metric({ title, children }: { title: string; children: React.ReactNode }) {
  return <Card><CardHeader className="pb-2"><CardTitle className="text-xs font-medium text-muted-foreground">{title}</CardTitle></CardHeader><CardContent className="text-lg font-semibold">{children}</CardContent></Card>;
}
