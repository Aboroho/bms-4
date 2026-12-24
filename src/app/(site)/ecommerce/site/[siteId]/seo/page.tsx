import type { Metadata } from 'next';
import { CmsIdentityForm } from '@/features/ecommerce/ui/cms/identity-form';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/server';
import { SitePageHeader } from '@/features/ecommerce/ui/site-dashboard/site-page-header';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Ecommerce site · SEO' };

/**
 * SEO: site-wide defaults. Individual products and static CMS pages may
 * override the title and description, so these are only fallbacks.
 */
export default async function SiteSeoPage({ params }: { params: Promise<{ siteId: string }> }) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  const site = await getEcommerceSiteAdmin(user, siteId);
  const canManage = user.isSuperAdmin || can(user, 'ecommerce.manage');

  return <div>
    <SitePageHeader title="SEO" description="Fallback title and description returned by this site’s public configuration." />
    <div className="space-y-4">
      <p className="rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">These defaults are returned by the public site configuration API for this site only. Individual products and static CMS pages override the title and description where they set their own, and published pages expose their own SEO fields through the content API.</p>
      <CmsIdentityForm site={site} canManage={canManage} />
      <p className="text-xs text-muted-foreground">The storefront itself is responsible for rendering meta tags, canonical URLs and its sitemap. BMS stores and serves the values; it does not generate the storefront’s pages.</p>
    </div>
  </div>;
}
