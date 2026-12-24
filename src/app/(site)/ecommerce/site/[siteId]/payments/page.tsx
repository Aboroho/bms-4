import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EcommercePaymentSettingsForm } from '@/features/ecommerce/ui/components/site-settings-forms';
import { getEcommercePaymentSettings, getEcommerceSiteAdmin, getEcommerceSitePaymentOverview } from '@/features/ecommerce/server';
import { SitePageHeader } from '@/features/ecommerce/ui/site-dashboard/site-page-header';
import { ecommerceSiteHref } from '@/features/ecommerce/ui/site-dashboard/site-nav-config';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Ecommerce site · Payments' };

/**
 * Payments: shows the EFFECTIVE, STORE-SCOPED payment configuration together
 * with its source. The store is the single source of truth; the preserved
 * legacy site-level bKash settings are shown separately and are never treated
 * as a second editable implementation of the same thing — they apply only while
 * the order-creation store has no saved configuration.
 */
export default async function SitePaymentsPage({ params }: { params: Promise<{ siteId: string }> }) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  const canManage = user.isSuperAdmin || can(user, 'ecommerce.manage');
  const [site, overview] = await Promise.all([
    getEcommerceSiteAdmin(user, siteId),
    getEcommerceSitePaymentOverview(user, siteId),
  ]);
  const legacySettings = canManage ? await getEcommercePaymentSettings(user, siteId) : null;
  const canEditStorePayments = Boolean(overview.sourceStore) && (user.isSuperAdmin || can(user, 'store.payments.manage'));
  const sourceLabel = overview.source === 'STORE'
    ? `Inherited from store ${overview.sourceStore ? `${overview.sourceStore.name} (${overview.sourceStore.code})` : ''}`
    : overview.source === 'SITE_FALLBACK'
      ? 'Legacy site-level configuration (preserved fallback)'
      : 'Not configured';

  return <div>
    <SitePageHeader title="Payments" description="The payment methods this site can offer at checkout, and exactly where that configuration comes from." />
    <div className="space-y-5">
      <Card>
        <CardHeader><CardTitle className="text-base">Effective checkout payment methods</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p className="text-muted-foreground">Effective source: <strong className="text-foreground">{sourceLabel}</strong></p>
          <div className="flex flex-wrap gap-2">
            <Badge variant={overview.codEnabled ? 'default' : 'secondary'}>COD {overview.codEnabled ? 'enabled' : 'disabled'}</Badge>
            <Badge variant={overview.bkash.enabled ? 'default' : 'secondary'}>bKash {overview.bkash.enabled ? `enabled (${overview.bkash.environment.toLowerCase()})` : 'disabled'}</Badge>
            <Badge variant={overview.sslcommerz.enabled ? 'default' : 'secondary'}>SSLCommerz {overview.sslcommerz.enabled ? `enabled (${overview.sslcommerz.environment.toLowerCase()})` : 'disabled'}</Badge>
          </div>
          <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
            <li>The site uses the payment methods of its <strong className="text-foreground">order-creation store</strong>, resolved server-side on every request. There is no duplicate site-level gateway configuration.</li>
            <li>SSLCommerz is store-scoped only and has no site-level equivalent.</li>
            {overview.source === 'SITE_FALLBACK' ? <li>This site still uses its preserved legacy site-level bKash configuration. Saving a payment configuration on the store below takes precedence from then on; existing data is never deleted.</li> : null}
            {!overview.storeConfigSaved && overview.sourceStore ? <li>The order store has no saved payment configuration yet, so the site fallback applies.</li> : null}
            {!overview.sourceStore ? <li className="text-destructive">This site has no order-creation store, so online payment cannot be taken at all.</li> : null}
          </ul>
          <div className="flex flex-wrap gap-2">
            {canEditStorePayments && overview.sourceStore
              ? <Link className="inline-block rounded-md border px-3 py-2 hover:bg-muted" href={`/ecommerce/site/store-payments/${overview.sourceStore.id}`}>Edit {overview.sourceStore.name}’s store payment settings →</Link>
              : overview.sourceStore
                ? <p className="text-xs text-muted-foreground">Editing {overview.sourceStore.name}’s payment settings requires the store payment permission.</p>
                : <Link className="inline-block rounded-md border px-3 py-2 hover:bg-muted" href={ecommerceSiteHref(site.id, 'stores')}>Choose an order-creation store →</Link>}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">What the storefront must do</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <p>The storefront may only offer a method the API reports as enabled for this site. The API re-checks the method on every order, so a stale browser cannot force a disabled gateway.</p>
          <p>Every payment must be verified server-side before an order is fulfilled. A shopper returning to a “thank you” page is not proof of payment — the storefront server must read the payment status from the API using the one-time token it received at checkout.</p>
          <p>bKash and SSLCommerz both return the shopper to the site’s configured storefront URL. If that URL is missing, not HTTPS, or does not match the storefront’s own address, checkout is refused with a validation error rather than sending the shopper somewhere untrusted.</p>
        </CardContent>
      </Card>

      {overview.legacySiteConfigExists && legacySettings ? <Card>
        <CardHeader><CardTitle className="text-base">Legacy site-level bKash settings (preserved)</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">These settings predate store-scoped payments and are preserved unchanged. They apply <strong className="text-foreground">only</strong> while the order-creation store has no saved payment configuration — once the store configuration is saved, it wins and this form no longer changes what the storefront offers.</p>
          <EcommercePaymentSettingsForm settings={legacySettings} />
        </CardContent>
      </Card> : null}
    </div>
  </div>;
}
