import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EcommercePaymentSettingsForm } from '@/features/ecommerce/ui/components/site-settings-forms';
import { getEcommerceSiteAdmin, getEcommerceSitePaymentOverview, getEcommercePaymentSettings } from '@/features/ecommerce/server';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Ecommerce CMS · Payments' };

type PageContext = { params: Promise<{ siteId: string }> };

/**
 * Payments (§10/§15): shows the EFFECTIVE, STORE-SCOPED payment configuration
 * with its source store — plus the preserved legacy site-level bKash settings
 * when they exist (data is never deleted; the store config takes precedence).
 */
export default async function CmsPaymentsPage({ params }: PageContext) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  const canManage = user.isSuperAdmin || can(user, 'ecommerce.manage');
  const [site, overview] = await Promise.all([
    getEcommerceSiteAdmin(user, siteId),
    getEcommerceSitePaymentOverview(user, siteId),
  ]);
  const legacySettings = canManage ? await getEcommercePaymentSettings(user, siteId) : null;
  const sourceLabel = overview.source === 'STORE'
    ? `Inherited from store ${overview.sourceStore ? `${overview.sourceStore.name} (${overview.sourceStore.code})` : ''}`
    : overview.source === 'SITE_FALLBACK'
      ? 'Legacy site-level configuration (preserved fallback)'
      : 'Not configured';
  return <div className="space-y-5">
    <Card>
      <CardHeader><CardTitle className="text-base">Effective checkout payment methods</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">Source: <strong className="text-foreground">{sourceLabel}</strong></p>
        <div className="flex flex-wrap gap-2">
          <Badge variant={overview.codEnabled ? 'default' : 'secondary'}>COD {overview.codEnabled ? 'enabled' : 'disabled'}</Badge>
          <Badge variant={overview.bkash.enabled ? 'default' : 'secondary'}>bKash {overview.bkash.enabled ? `enabled (${overview.bkash.environment.toLowerCase()})` : 'disabled'}</Badge>
          <Badge variant={overview.sslcommerz.enabled ? 'default' : 'secondary'}>SSLCommerz {overview.sslcommerz.enabled ? `enabled (${overview.sslcommerz.environment.toLowerCase()})` : 'disabled'}</Badge>
        </div>
        <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
          <li>The site uses the payment methods of its <strong className="text-foreground">order-creation store</strong> — resolved server-side on every request. There is no duplicate site-level gateway configuration.</li>
          {overview.source === 'SITE_FALLBACK' ? <li>This site still uses its preserved legacy site-level bKash configuration. Saving a payment configuration on the store below takes precedence from then on; existing data is never deleted.</li> : null}
          {!overview.storeConfigSaved && overview.sourceStore ? <li>The order store has no saved payment configuration yet.</li> : null}
        </ul>
        {overview.sourceStore && (user.isSuperAdmin || can(user, 'store.payments.manage'))
          ? <Link className="inline-block rounded-md border px-3 py-2 hover:bg-muted" href={`/cms/store-payments/${overview.sourceStore.id}`}>Edit {overview.sourceStore.name}’s store payment settings →</Link>
          : null}
      </CardContent>
    </Card>
    {overview.legacySiteConfigExists && legacySettings ? <Card>
      <CardHeader><CardTitle className="text-base">Legacy site-level bKash settings (preserved)</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">These settings predate store-scoped payments and are preserved unchanged. They only apply while the order-creation store has no saved payment configuration.</p>
        <EcommercePaymentSettingsForm settings={legacySettings} />
      </CardContent>
    </Card> : null}
  </div>;
}
