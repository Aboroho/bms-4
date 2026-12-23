import type { Metadata } from 'next';

import { PageHeader } from '@/components/shared/page-header';
import { CatalogueSettings } from '@/features/settings/ui/components/catalogue/catalogue-settings';
import { listCatalogueSettings } from '@/features/settings/server';
import { canAny, requireAnyPermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Catalogue settings' };

/**
 * Catalogue vocabulary settings, organised as Categories / Brands / Attributes
 * tabs. Lives under the Catalog navigation group — the global settings
 * navigation deliberately stays out of this page.
 */
export default async function CatalogueSettingsPage() {
  const user = await requireAnyPermission('catalog.categories.manage', 'catalog.brands.manage', 'catalog.attributes.manage');
  const { categories, brands, attributes } = await listCatalogueSettings();

  return (
    <div className="space-y-5">
      <PageHeader
        title="Catalogue settings"
        description="The vocabulary products are built from. Nothing is ever deleted while a product still refers to it — hiding a value stops it being offered without changing existing products or old orders."
        breadcrumbs={[{ label: 'Catalog' }, { label: 'Catalogue settings' }]}
      />
      <CatalogueSettings
        categories={categories}
        brands={brands}
        attributes={attributes}
        canManage={user.isSuperAdmin || canAny(user, 'catalog.categories.manage', 'catalog.brands.manage', 'catalog.attributes.manage')}
      />
    </div>
  );
}
