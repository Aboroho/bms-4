import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { PageHeader } from '@/components/shared/page-header';
import { getStoreDeliverySettings } from '@/features/store-delivery/server';
import { StoreDeliveryEditor } from '@/features/store-delivery/ui/components/store-delivery-editor';
import { requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Store delivery charges' };

type PageContext = { params: Promise<{ storeId: string }> };

/**
 * One store's delivery-charge editor. Lives under the Orders navigation
 * group — the global settings navigation deliberately stays out of this page.
 */
export default async function StoreDeliveryChargePage({ params }: PageContext) {
  await requirePermission('store.settings.view');
  const { storeId } = await params;
  const settings = await getStoreDeliverySettings(storeId);
  if (!settings) notFound();

  return (
    <div className="space-y-5">
      <PageHeader
        title={`${settings.storeName} · Delivery charges`}
        description="The default charge plus any district groups. Higher priority wins; districts without a group use the default."
        breadcrumbs={[
          { label: 'Orders' },
          { label: 'Delivery charges', href: '/order/delivery_charge' },
          { label: settings.storeName },
        ]}
      />
      <StoreDeliveryEditor settings={settings} />
    </div>
  );
}
