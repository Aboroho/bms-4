import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EcommerceStoresForm } from '@/features/ecommerce/ui/components/site-settings-forms';
import { getEcommerceSiteAdmin, listEcommerceStoreOptions } from '@/features/ecommerce/server';
import { SitePageHeader } from '@/features/ecommerce/ui/site-dashboard/site-page-header';
import { ecommerceSiteHref } from '@/features/ecommerce/ui/site-dashboard/site-nav-config';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Ecommerce site · Stores & inventory' };

/**
 * Stores & inventory. The site associates existing stores; it never owns stock.
 * Availability exposed to the storefront is the aggregate of the AVAILABLE
 * bucket across the associated active stores, and orders are always created in
 * the configured order-creation store — exactly as before this consolidation.
 */
export default async function SiteStoresPage({ params }: { params: Promise<{ siteId: string }> }) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  const canManage = user.isSuperAdmin || can(user, 'ecommerce.manage');
  const [site, options] = await Promise.all([
    getEcommerceSiteAdmin(user, siteId),
    canManage ? listEcommerceStoreOptions(user) : Promise.resolve([]),
  ]);
  const orderStore = site.stores.find((store) => store.isOrderStore) ?? null;

  return <div>
    <SitePageHeader title="Stores & inventory" description="Which existing stores this site draws stock from, and which one its orders are created in." />
    <div className="space-y-5">
      {canManage
        ? <EcommerceStoresForm siteId={site.id} stores={site.stores} options={options} />
        : <Card><CardHeader><CardTitle className="text-base">Associated stores</CardTitle></CardHeader><CardContent className="flex flex-wrap gap-2">{site.stores.length ? site.stores.map((store) => <Badge key={store.storeId} variant={store.isActive ? 'outline' : 'secondary'}>{store.name} ({store.code}){store.isOrderStore ? ' · order store' : ''}{store.isActive ? '' : ' · inactive'}</Badge>) : <p className="text-sm text-muted-foreground">No stores are associated with this site.</p>}</CardContent></Card>}

      <Card>
        <CardHeader><CardTitle className="text-base">Order-creation store and stock behaviour</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          {orderStore
            ? <p>Orders from this site are created in <strong className="text-foreground">{orderStore.name} ({orderStore.code})</strong> through the existing BMS order service, under the normal stock reservation policy. Nothing in Ecommerce bypasses it.</p>
            : <p className="text-destructive">No order-creation store is selected, so checkout and delivery quoting are blocked for this site. Choose one under <Link className="underline" href={ecommerceSiteHref(site.id, 'general')}>General</Link>.</p>}
          <p>The storefront receives one aggregated availability figure per product — the sum of the <strong className="text-foreground">AVAILABLE</strong> bucket across the associated active stores. Booked, incoming-transit and damaged stock never count and are never shown, and the storefront cannot choose a store.</p>
          <p>If the order store cannot fulfil a line but an associated store can, the order is still created in the order store with the existing internal store-transfer label; the customer only sees “Order processing”. If stock is short everywhere, the order becomes a Pre-order with your configured message.</p>
          <p>Delivery charges and payment configuration are read from the order-creation store — they are never configured twice. See <Link className="text-foreground underline underline-offset-2" href={ecommerceSiteHref(site.id, 'delivery')}>Delivery</Link> and <Link className="text-foreground underline underline-offset-2" href={ecommerceSiteHref(site.id, 'payments')}>Payments</Link>.</p>
        </CardContent>
      </Card>
    </div>
  </div>;
}
