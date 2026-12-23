import type { Metadata } from 'next';
import { EcommerceCatalogForm } from '@/features/ecommerce/ui/components/site-settings-forms';
import { getEcommerceSiteAdmin, listEcommerceProductOptions } from '@/features/ecommerce/server';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Ecommerce CMS · Catalogue' };

type PageContext = { params: Promise<{ siteId: string }> };

/** Catalogue publication for this site (§2). */
export default async function CmsCataloguePage({ params }: PageContext) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  const canManage = user.isSuperAdmin || can(user, 'ecommerce.manage');
  const [site, products] = await Promise.all([
    getEcommerceSiteAdmin(user, siteId),
    canManage ? listEcommerceProductOptions(user, siteId) : Promise.resolve([]),
  ]);
  if (!canManage) return <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">You need the “Manage Ecommerce sites” permission to change catalogue publication.</p>;
  return <EcommerceCatalogForm siteId={site.id} products={products} catalogMode={site.configuration?.catalogMode ?? 'ALL_ACTIVE'} />;
}
