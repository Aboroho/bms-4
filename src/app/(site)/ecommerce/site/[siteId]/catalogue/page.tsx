import type { Metadata } from 'next';
import { EcommerceCatalogForm } from '@/features/ecommerce/ui/components/site-settings-forms';
import { getEcommerceSiteAdmin, listEcommerceProductOptions } from '@/features/ecommerce/server';
import { SitePageHeader } from '@/features/ecommerce/ui/site-dashboard/site-page-header';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Ecommerce site · Catalogue' };

/**
 * Catalogue publication is **site-specific** by design: the same master product
 * can be published on one site and hidden on another without duplicating the
 * product itself. Prices, stock and product data stay owned by the business and
 * its stores, and are never edited here.
 */
export default async function SiteCataloguePage({ params }: { params: Promise<{ siteId: string }> }) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  const canManage = user.isSuperAdmin || can(user, 'ecommerce.manage');
  const [site, products] = await Promise.all([
    getEcommerceSiteAdmin(user, siteId),
    canManage ? listEcommerceProductOptions(user, siteId) : Promise.resolve([]),
  ]);

  return <div>
    <SitePageHeader title="Catalogue" description="Choose which master products this site publishes. Publication is per site — products, prices and stock stay owned by the business and its stores." />
    {canManage
      ? <EcommerceCatalogForm siteId={site.id} products={products} catalogMode={site.configuration?.catalogMode ?? 'ALL_ACTIVE'} />
      : <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">You need the “Manage Ecommerce sites” permission to change catalogue publication.</p>}
  </div>;
}
