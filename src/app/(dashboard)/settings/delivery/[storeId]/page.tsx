import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { SectionTabs } from '@/components/shared/section-tabs';
import { getStoreDeliverySettings } from '@/features/store-delivery/server';
import { StoreDeliveryEditor } from '@/features/store-delivery/ui/components/store-delivery-editor';

export const metadata: Metadata = { title: 'Store delivery charges' };

type PageContext = { params: Promise<{ storeId: string }> };

export default async function StoreDeliverySettingsPage({ params }: PageContext) {
  await requirePermission('settings.manage');
  const { storeId } = await params;
  const settings = await getStoreDeliverySettings(storeId);
  if (!settings) notFound();

  return (
    <div className="space-y-5">
      <PageHeader
        title={`${settings.storeName} · Delivery charges`}
        description="The default charge plus any district groups. Higher priority wins; districts without a group use the default."
        breadcrumbs={[
          { label: 'Administration' },
          { label: 'Delivery charges', href: '/settings/delivery' },
          { label: settings.storeName },
        ]}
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
      <StoreDeliveryEditor settings={settings} />
    </div>
  );
}
