import type { Metadata } from 'next';
import Link from 'next/link';
import { EcommerceCredentialsPanel } from '@/features/ecommerce/ui/components/credentials-panel';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/server';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Ecommerce CMS · API & integrations' };

type PageContext = { params: Promise<{ siteId: string }> };

/** API credentials and integrations for this site (§2/§13). */
export default async function CmsApiPage({ params }: PageContext) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  const site = await getEcommerceSiteAdmin(user, siteId);
  const canManage = user.isSuperAdmin || can(user, 'ecommerce.keys.manage');
  return <div className="space-y-4">
    <EcommerceCredentialsPanel siteId={site.id} credentials={site.credentials} canManage={canManage} />
    <div className="flex flex-wrap gap-2 text-sm">
      <Link className="rounded-md border px-3 py-2 hover:bg-muted" href={`/ecommerce/${site.id}/tracking`}>Tracking integrations</Link>
      <Link className="rounded-md border px-3 py-2 hover:bg-muted" href={`/ecommerce/${site.id}/analytics`}>Analytics</Link>
      <Link className="rounded-md border px-3 py-2 hover:bg-muted" href={`/ecommerce/${site.id}/playground`}>API playground</Link>
      <Link className="rounded-md border px-3 py-2 hover:bg-muted" href="/ecommerce/docs">API documentation</Link>
    </div>
  </div>;
}
