import type { Metadata } from 'next';
import { EcommerceStoresForm } from '@/features/ecommerce/ui/components/site-settings-forms';
import { SectionCard } from '@/features/ecommerce/ui/components/admin-shared';
import { getEcommerceSiteAdmin, listEcommerceStoreOptions } from '@/features/ecommerce/server';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Ecommerce CMS · Stores' };

type PageContext = { params: Promise<{ siteId: string }> };

/** Order-creation store + associated stock stores (§2/§3). */
export default async function CmsStoresPage({ params }: PageContext) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  const canManage = user.isSuperAdmin || can(user, 'ecommerce.manage');
  const [site, options] = await Promise.all([
    getEcommerceSiteAdmin(user, siteId),
    canManage ? listEcommerceStoreOptions(user) : Promise.resolve([]),
  ]);
  const orderStore = site.stores.find((store) => store.isOrderStore) ?? null;
  return <div className="space-y-5">
    <SectionCard title="Stock policy for this storefront" description="Exactly ONE store creates this site’s orders; multiple associated stores contribute sellable stock.">
      <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted-foreground">
        <li><strong className="text-foreground">Public availability</strong> = aggregated <strong className="text-foreground">Available</strong> bucket across the associated active stores only. Booked, Incoming Transit and Damaged stock are never counted or exposed.</li>
        <li><strong className="text-foreground">Case A</strong> — the order store has the stock: the order follows the normal BMS workflow.</li>
        <li><strong className="text-foreground">Case B</strong> — the order store is short but the associated stores together can cover the line: the order is still created in the order store, goes internally On hold with the existing <strong className="text-foreground">Store transfer requested</strong> label, and the customer sees “Order processing”. Inventory moves only through the existing transfer workflow and ledger — balances are never edited directly.</li>
        <li><strong className="text-foreground">Case C</strong> — total Available stock is insufficient: the order is a customer-facing <strong className="text-foreground">Pre-order</strong> using the message configured under General.</li>
        <li>The order-creation store ({orderStore ? <strong className="text-foreground">{orderStore.name} ({orderStore.code})</strong> : 'not configured'}) also owns this site’s delivery charges and payment methods.</li>
      </ul>
    </SectionCard>
    {canManage ? <EcommerceStoresForm siteId={site.id} stores={site.stores} options={options} /> : null}
  </div>;
}
