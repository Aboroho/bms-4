import type { Metadata } from 'next';

import { PageHeader } from '@/components/shared/page-header';
import { SectionTabs } from '@/components/shared/section-tabs';
import { CatalogueManager } from '@/features/settings/ui/components//catalogue-manager';
import { listCatalogueSettings } from '@/features/settings/server';
import { canAny, requireAnyPermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Catalogue settings' };

export default async function CatalogueSettingsPage() {
  const user = await requireAnyPermission('catalog.categories.manage', 'catalog.brands.manage', 'catalog.attributes.manage');
  const { categories, brands, attributes } = await listCatalogueSettings();

  return (
    <div className="space-y-5">
      <PageHeader
        title="Catalogue settings"
        description="The vocabulary products are built from. Nothing is ever deleted — hiding a value stops it being offered without changing existing products or old orders."
        breadcrumbs={[{ label: 'Administration' }, { label: 'Catalogue settings' }]}
      />
      <SectionTabs
        label="Settings sections"
        items={[
          { href: '/settings/general', label: 'General' },
          { href: '/settings/delivery', label: 'Delivery' },
          { href: '/settings/catalog', label: 'Catalogue' },
          { href: '/settings/courier', label: 'Courier' },
          { href: '/settings/printing', label: 'Printing' },
          { href: '/admin/users', label: 'Users' },
          { href: '/admin/roles', label: 'Roles' },
        ]}
      />
      <CatalogueManager categories={categories} brands={brands} attributes={attributes} canManage={user.isSuperAdmin || canAny(user, 'catalog.categories.manage', 'catalog.brands.manage', 'catalog.attributes.manage')} />
    </div>
  );
}
