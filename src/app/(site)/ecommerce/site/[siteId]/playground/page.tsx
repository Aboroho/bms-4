import type { Metadata } from 'next';
import Link from 'next/link';
import { EcommercePlayground } from '@/features/ecommerce/ui/components/playground';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/server';
import { SitePageHeader } from '@/features/ecommerce/ui/site-dashboard/site-page-header';
import { ecommerceSiteHref } from '@/features/ecommerce/ui/site-dashboard/site-nav-config';
import { requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Ecommerce site · API playground' };

/**
 * API Playground: real requests against the real API for this site.
 *
 * The warning text is deliberate and precise. A temporary test credential is a
 * short-lived, limited-scope key — it is NOT an isolated database and it does
 * NOT prevent persistent changes.
 */
export default async function SitePlaygroundPage({ params }: { params: Promise<{ siteId: string }> }) {
  const user = await requirePermission('ecommerce.view', 'ecommerce.playground');
  const { siteId } = await params;
  const site = await getEcommerceSiteAdmin(user, siteId);

  return <div>
    <SitePageHeader
      title="API Playground"
      description={`Send real requests to the Ecommerce API for ${site.name}. Every request passes through the same authentication, scope and site checks a storefront does.`}
      actions={<Link className="rounded-md border px-3 py-2 text-sm hover:bg-muted" href={ecommerceSiteHref(site.id, 'integrations/manage')}>Using the playground safely</Link>}
    />
    <div className="space-y-4">
      <div className="rounded-lg border border-amber-500/50 bg-amber-500/5 p-3 text-sm">
        <p className="font-semibold">What a temporary test credential does — and does not — do</p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
          <li>It is a short-lived key (five minutes, deleted as soon as the request finishes) with <code>read</code>, <code>write</code> and <code>customer</code> scopes, bound to this site only.</li>
          <li>It does <strong className="text-foreground">not</strong> create an isolated database, a separate inventory pool or a sandboxed order pipeline. There is no sandbox mode.</li>
          <li>An order created with it is marked as test data, but it is created in the real order-creation store under the real stock reservation policy — it can reduce real available stock and it appears in the ordinary order lists unless filtered out.</li>
          <li>Customer accounts, addresses, wishlists and reviews created here are real and permanent. Nothing is rolled back when the request finishes.</li>
          <li>bKash and SSLCommerz cannot be started with a temporary test credential at all, and analytics provider events are refused, so the playground cannot send fake conversions to Meta, Google or TikTok.</li>
          <li>Pasting a live API key instead runs the request with that key’s real permissions and real effects.</li>
        </ul>
      </div>
      <EcommercePlayground siteId={site.id} />
    </div>
  </div>;
}
