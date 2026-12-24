import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { CmsIdentityForm } from '@/features/ecommerce/ui/cms/identity-form';
import { ecommerceEmailProviderStatus, getEcommerceSiteAdmin } from '@/features/ecommerce/server';
import { SitePageHeader } from '@/features/ecommerce/ui/site-dashboard/site-page-header';
import { ecommerceSiteHref } from '@/features/ecommerce/ui/site-dashboard/site-nav-config';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Ecommerce site · Customers' };

/**
 * Customers: the customer-account policy of this site. Accounts, sessions,
 * addresses, orders and wishlists are strictly site-scoped — the same person
 * shopping on two sites has two unrelated accounts, and neither site can read
 * the other's records through the API.
 */
export default async function SiteCustomersPage({ params }: { params: Promise<{ siteId: string }> }) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  const site = await getEcommerceSiteAdmin(user, siteId);
  const canManage = user.isSuperAdmin || can(user, 'ecommerce.manage');
  const email = ecommerceEmailProviderStatus();

  return <div>
    <SitePageHeader title="Customers" description="How customer accounts, guest checkout and password recovery behave on this site." />
    <div className="space-y-5">
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="text-base">Customer accounts &amp; guest checkout</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm text-muted-foreground">
            <p>Guest checkout: <Badge variant={site.configuration?.guestCheckoutEnabled ? 'default' : 'secondary'}>{site.configuration?.guestCheckoutEnabled ? 'Enabled' : 'Account required'}</Badge></p>
            <p>Toggle guest checkout under <Link className="underline" href={ecommerceSiteHref(site.id, 'general')}>General</Link>. Guests can always track an order with its order code and phone number, keep a wishlist through an opaque device token, and submit reviews without creating an account.</p>
            <p>Every account, address, order and wishlist record is scoped to this site. The API resolves the customer from the session token and this site — a customer id sent by the storefront is never trusted, so one site’s customer can never reach another site’s data.</p>
            <p>Sign-in, registration, password reset, review submission, wishlist writes, checkout and guest tracking are each rate limited per site.</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-base">Password reset email delivery</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm text-muted-foreground">
            <p>Email provider: <Badge variant={email.configured ? 'default' : 'secondary'}>{email.provider}{email.configured ? '' : ' (not configured)'}</Badge></p>
            <p>Reset tokens are cryptographically random, stored only as hashes, single use and expire after 30 minutes. The request endpoint answers identically whether or not the address exists, so it cannot be used to discover accounts, and completing a reset signs the account out everywhere.</p>
            <p>{email.provider === 'console' ? 'The console provider writes reset emails to the server log — configure SMTP for real delivery. Until then customers will not receive reset messages.' : 'SMTP delivery is configured through environment variables.'}</p>
          </CardContent>
        </Card>
      </div>
      <CmsIdentityForm site={site} canManage={canManage} />
    </div>
  </div>;
}
