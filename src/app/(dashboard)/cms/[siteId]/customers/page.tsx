import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { CmsIdentityForm } from '@/features/ecommerce/ui/cms/identity-form';
import { ecommerceEmailProviderStatus, getEcommerceSiteAdmin } from '@/features/ecommerce/server';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Ecommerce CMS · Customers' };

type PageContext = { params: Promise<{ siteId: string }> };

/** Customer-facing settings: accounts, guest checkout, password reset (§2/§7). */
export default async function CmsCustomersPage({ params }: PageContext) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  const site = await getEcommerceSiteAdmin(user, siteId);
  const canManage = user.isSuperAdmin || can(user, 'ecommerce.manage');
  const email = ecommerceEmailProviderStatus();
  return <div className="space-y-5">
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader><CardTitle className="text-base">Customer accounts & guest checkout</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <p>Guest checkout: <Badge variant={site.configuration?.guestCheckoutEnabled ? 'default' : 'secondary'}>{site.configuration?.guestCheckoutEnabled ? 'Enabled' : 'Account required'}</Badge></p>
          <p>Toggle guest checkout under <Link className="underline" href={`/cms/${site.id}/general`}>General</Link>. Guests can always track orders with their order code + phone, keep a wishlist via an opaque device token, and submit reviews without creating an account.</p>
          <p>Login, registration, password reset, reviews, wishlist writes, checkout and guest tracking are all rate limited per site in the BMS API.</p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="text-base">Password reset email delivery</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <p>Email provider: <Badge variant={email.configured ? 'default' : 'secondary'}>{email.provider}{email.configured ? '' : ' (not configured)'}</Badge></p>
          <p>Reset tokens are crypto-random, stored only as hashes, single use, and expire after 30 minutes. The request endpoint always answers identically whether or not the email exists, and completing a reset signs the account out everywhere.</p>
          <p>{email.provider === 'console' ? 'The console provider writes reset emails to the server log — configure EMAIL_PROVIDER=smtp with SMTP_* variables for real delivery (see docs/ecommerce-platform.md).' : 'SMTP delivery is configured through environment variables.'}</p>
        </CardContent>
      </Card>
    </div>
    <CmsIdentityForm site={site} canManage={canManage} />
  </div>;
}
