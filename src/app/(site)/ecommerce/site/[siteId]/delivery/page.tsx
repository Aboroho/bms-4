import type { Metadata } from 'next';
import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/server';
import { SitePageHeader } from '@/features/ecommerce/ui/site-dashboard/site-page-header';
import { ecommerceSiteHref } from '@/features/ecommerce/ui/site-dashboard/site-nav-config';
import { getStoreDeliverySettings } from '@/features/store-delivery/server';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Ecommerce site · Delivery' };

/**
 * Delivery: a read-only view of the STORE-OWNED delivery configuration this site
 * inherits from its order-creation store. There is deliberately no editable
 * site-level delivery configuration — the store is the single source of truth
 * and is edited in the store's own delivery-charge page.
 */
export default async function SiteDeliveryPage({ params }: { params: Promise<{ siteId: string }> }) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  const site = await getEcommerceSiteAdmin(user, siteId);
  const canDeliverySettings = user.isSuperAdmin || can(user, 'store.settings.view');
  const orderStoreId = site.configuration?.orderStoreId ?? null;
  const orderStore = site.stores.find((store) => store.isOrderStore) ?? null;
  const settings = orderStoreId && canDeliverySettings ? await getStoreDeliverySettings(orderStoreId) : null;

  return <div>
    <SitePageHeader title="Delivery" description="The delivery rates this site inherits from its order-creation store. Delivery is store-owned — there is no separate site-level setting to keep in sync." />
    <div className="space-y-5">
      <Card>
        <CardHeader><CardTitle className="text-base">Store-scoped delivery — inherited, never duplicated</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <p>The storefront quotes and charges delivery from the <strong className="text-foreground">order-creation store’s</strong> delivery configuration, resolved server-side on every checkout. The browser can never choose or override the charge, and each order keeps the charge it was created with as a historical record.</p>
          {orderStoreId
            ? <p>Effective source: <strong className="text-foreground">store {orderStore ? `${orderStore.name} (${orderStore.code})` : orderStoreId}</strong></p>
            : <p className="text-destructive">No order-creation store is configured, so delivery cannot be quoted and checkout is blocked. <Link className="underline" href={ecommerceSiteHref(site.id, 'stores')}>Choose one under Stores &amp; inventory.</Link></p>}
          {orderStoreId && canDeliverySettings ? <Link className="inline-block rounded-md border px-3 py-2 text-foreground hover:bg-muted" href={`/order/delivery_charge/${orderStoreId}`}>Edit this store’s delivery charges →</Link> : null}
          {orderStoreId && !canDeliverySettings ? <p className="text-xs">Editing the store’s charges requires the store settings permission. Ask an administrator, or open the store’s delivery page if you have access.</p> : null}
        </CardContent>
      </Card>

      {settings ? <Card>
        <CardHeader><CardTitle className="text-base">Inherited configuration (read-only)</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <p>Default delivery charge: <strong className="text-foreground">৳{settings.defaultDeliveryCharge}</strong></p>
          {settings.groups.length
            ? <ul className="list-disc space-y-1 pl-5">{settings.groups.map((group) => <li key={group.id}>{group.name} (priority {group.priority}): <strong className="text-foreground">৳{group.deliveryCharge}</strong> — {group.districts.length} district(s)</li>)}</ul>
            : <p>No district groups — the default charge applies to every district.</p>}
          <p className="text-xs">Districts not listed in a group fall back to the default charge. An unrecognised district is rejected at checkout rather than being charged the default silently.</p>
        </CardContent>
      </Card> : !canDeliverySettings ? <EmptyState title="Delivery details hidden" description="You can see that delivery is store-scoped, but viewing the store's charge configuration requires the store settings permission." /> : null}
    </div>
  </div>;
}
