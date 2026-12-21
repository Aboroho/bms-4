import type { Metadata } from 'next';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { SectionTabs } from '@/components/shared/section-tabs';
import { listStoreDeliverySettings } from '@/features/store-delivery/server';
import { StoreDeliveryStoreList } from '@/features/store-delivery/ui/components/store-delivery-store-list';

export const metadata: Metadata = { title: 'Delivery charges' };

/** Delivery charges are configured per store; this page picks the store. */
export default async function DeliverySettingsPage() {
  await requirePermission('settings.manage');
  const stores = await listStoreDeliverySettings();

  return (
    <div className="space-y-5">
      <PageHeader
        title="Delivery charges"
        description="Each store owns its default delivery charge and district groups. Normal orders and every connected storefront quote from the same rules."
        breadcrumbs={[{ label: 'Administration' }, { label: 'Delivery charges' }]}
      />
      <SectionTabs
        label="Settings sections"
        items={[
          { href: '/settings/general', label: 'General' },
          { href: '/settings/delivery', label: 'Delivery' },
          { href: '/settings/catalog', label: 'Catalogue' },
          { href: '/settings/courier', label: 'Courier' },
          { href: '/settings/price-tags', label: 'Price tags' },
          { href: '/settings/invoice', label: 'Invoice' },
          { href: '/admin/users', label: 'Users' },
          { href: '/admin/roles', label: 'Roles' },
        ]}
      />
      <StoreDeliveryStoreList stores={stores} />
    </div>
  );
}
