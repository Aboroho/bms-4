import type { Metadata } from 'next';
import { CmsIdentityForm } from '@/features/ecommerce/ui/cms/identity-form';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/server';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Ecommerce CMS · SEO' };

type PageContext = { params: Promise<{ siteId: string }> };

/** Site-wide SEO defaults (page-level SEO lives on each static page) (§2/§8). */
export default async function CmsSeoPage({ params }: PageContext) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  const site = await getEcommerceSiteAdmin(user, siteId);
  const canManage = user.isSuperAdmin || can(user, 'ecommerce.manage');
  return <div className="space-y-4">
    <p className="rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">These defaults are returned by the public site config API. Individual products and static CMS pages can override title and description; published pages expose their own SEO fields.</p>
    <CmsIdentityForm site={site} canManage={canManage} />
  </div>;
}
