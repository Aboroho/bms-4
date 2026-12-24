import type { Metadata } from 'next';
import { CmsIdentityForm } from '@/features/ecommerce/ui/cms/identity-form';
import { EcommerceConfigForm } from '@/features/ecommerce/ui/components/site-settings-forms';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/server';
import { SitePageHeader } from '@/features/ecommerce/ui/site-dashboard/site-page-header';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Ecommerce site · General' };

/**
 * General: the site's own identity, domain and storefront behaviour. These
 * settings belong to the site itself. Store-owned settings — delivery charges
 * and payment configuration — are never duplicated here; they are shown on
 * their own pages with their effective source.
 */
export default async function SiteGeneralPage({ params }: { params: Promise<{ siteId: string }> }) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  const site = await getEcommerceSiteAdmin(user, siteId);
  const canManage = user.isSuperAdmin || can(user, 'ecommerce.manage');

  return <div>
    <SitePageHeader title="General" description="Identity, storefront address, checkout behaviour and messaging for this site." />
    <div className="space-y-5">
      <CmsIdentityForm site={site} canManage={canManage} />
      {canManage
        ? <EcommerceConfigForm site={site} />
        : <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">You can view this site. Changing its configuration requires the “Manage Ecommerce sites” permission.</p>}
      <p className="rounded-lg border bg-muted/40 p-3 text-xs text-muted-foreground">The storefront base URL must be the exact HTTPS origin of the storefront. Payment return URLs and browser tracking are validated against it, and delivery charges and payment gateways are configured on the site’s order-creation store, not here.</p>
    </div>
  </div>;
}
