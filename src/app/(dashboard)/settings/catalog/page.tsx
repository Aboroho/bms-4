import type { Metadata } from 'next';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { CatalogueManager } from '@/features/settings/components/catalogue-manager';
import { listCatalogueSettings } from '@/features/settings/service';

export const metadata: Metadata = { title: 'Catalogue settings' };

export default async function CatalogueSettingsPage() {
  const user = await requirePermission('catalog_settings.manage');
  const { categories, brands, attributes } = await listCatalogueSettings();

  return (
    <div className="space-y-5">
      <PageHeader
        title="Catalogue settings"
        description="The vocabulary products are built from. Nothing is ever deleted — hiding a value stops it being offered without changing existing products or old orders."
        breadcrumbs={[{ label: 'Administration' }, { label: 'Catalogue settings' }]}
      />
      <CatalogueManager categories={categories} brands={brands} attributes={attributes} canManage={user.isAdministrator || user.permissions.has('catalog_settings.manage')} />
    </div>
  );
}
