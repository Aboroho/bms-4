import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight, CheckCircle2, CircleAlert } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { requirePermission, can } from '@/lib/auth/authorize';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/server';
import { SitePageHeader } from '@/features/ecommerce/ui/site-dashboard/site-page-header';
import { ecommerceSiteHref } from '@/features/ecommerce/ui/site-dashboard/site-nav-config';

export const metadata: Metadata = { title: 'Ecommerce site · Overview' };

/**
 * Overview: the single starting point for a site. It replaces the two legacy
 * dashboards' landing pages and links only inside the consolidated site
 * dashboard — never to a duplicate `/cms/[siteId]` or `/ecommerce/[siteId]` page.
 */
export default async function SiteOverviewPage({ params }: { params: Promise<{ siteId: string }> }) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  const site = await getEcommerceSiteAdmin(user, siteId);
  const config = site.configuration;

  const checklist = [
    { done: Boolean(site.publicBaseUrl), label: 'Storefront URL set', href: 'general', detail: 'Required by bKash, SSLCommerz and browser tracking.' },
    { done: site.stores.length > 0, label: 'Stores associated', href: 'stores', detail: 'Stock availability is aggregated across these stores.' },
    { done: Boolean(config?.orderStoreId), label: 'Order-creation store chosen', href: 'stores', detail: 'Orders, delivery and payment configuration all resolve from it.' },
    { done: site.counts.products > 0, label: 'Products published', href: 'catalogue', detail: 'Only published products are visible to the API.' },
    { done: site.credentials.some((credential) => !credential.revokedAt && !credential.isTest), label: 'Live API credential issued', href: 'integrations', detail: 'A storefront cannot call the API without one.' },
    { done: !site.isActive ? false : true, label: 'Site active', href: 'general', detail: 'An inactive site refuses every API request.' },
  ];
  const outstanding = checklist.filter((item) => !item.done);

  const cards = [
    { label: 'Orders', value: site.counts.orders, href: 'analytics' },
    { label: 'Published products', value: site.counts.products, href: 'catalogue' },
    { label: 'Tracking events', value: site.counts.trackingLogs, href: 'tracking' },
    { label: 'Associated stores', value: site.stores.length, href: 'stores' },
  ];

  return <div>
    <SitePageHeader
      title="Overview"
      description={`Everything about ${site.name} in one place. This dashboard is scoped to this site only.`}
      actions={can(user, 'ecommerce.playground') ? <Link className="rounded-md border px-3 py-2 text-sm hover:bg-muted" href={ecommerceSiteHref(site.id, 'playground')}>Open API playground</Link> : null}
    />

    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map((card) => <Link key={card.label} href={ecommerceSiteHref(site.id, card.href)} className="rounded-xl border bg-card p-4 transition-colors hover:bg-muted/40">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">{card.label}</p>
        <p className="mt-1 text-2xl font-semibold">{card.value}</p>
        <p className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground">Manage <ArrowRight className="size-3" /></p>
      </Link>)}
    </div>

    <div className="mt-5 grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader><CardTitle className="text-base">Setup checklist</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm">
          {checklist.map((item) => <Link key={item.label} href={ecommerceSiteHref(site.id, item.href)} className="flex items-start gap-3 rounded-md border p-3 hover:bg-muted/40">
            {item.done ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" /> : <CircleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" />}
            <span className="min-w-0">
              <span className="font-medium">{item.label}</span>
              <span className="block text-xs text-muted-foreground">{item.detail}</span>
            </span>
          </Link>)}
          {outstanding.length ? <p className="text-xs text-muted-foreground">{outstanding.length} item{outstanding.length === 1 ? '' : 's'} still to complete.</p> : <p className="text-xs text-muted-foreground">This site is fully configured.</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Site facts</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[160px_minmax(0,1fr)]">
            <dt className="text-muted-foreground">Slug</dt><dd className="font-mono text-xs">{site.slug}</dd>
            <dt className="text-muted-foreground">Status</dt><dd><Badge variant={site.isActive ? 'default' : 'secondary'}>{site.isActive ? 'Active' : 'Inactive'}</Badge></dd>
            <dt className="text-muted-foreground">Storefront URL</dt><dd className="break-all">{site.publicBaseUrl ?? 'Not set'}</dd>
            <dt className="text-muted-foreground">Currency</dt><dd>{config?.currency ?? '—'}</dd>
            <dt className="text-muted-foreground">Guest checkout</dt><dd>{config?.guestCheckoutEnabled ? 'Enabled' : 'Disabled'}</dd>
            <dt className="text-muted-foreground">Low-stock orders</dt><dd>{config?.allowLowStockOrders ? 'Allowed' : 'Blocked'}</dd>
            <dt className="text-muted-foreground">Order store</dt><dd>{site.stores.find((store) => store.isOrderStore)?.name ?? 'Not chosen'}</dd>
            <dt className="text-muted-foreground">Live credentials</dt><dd>{site.credentials.filter((credential) => !credential.revokedAt && !credential.isTest).length}</dd>
          </dl>
          <div className="flex flex-wrap gap-2 pt-1">
            <Link className="rounded-md border px-3 py-2 text-sm hover:bg-muted" href={ecommerceSiteHref(site.id, 'integrations')}>Integrations</Link>
            <Link className="rounded-md border px-3 py-2 text-sm hover:bg-muted" href={ecommerceSiteHref(site.id, 'general')}>General settings</Link>
          </div>
        </CardContent>
      </Card>
    </div>
  </div>;
}
