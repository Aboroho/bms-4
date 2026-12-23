import type { Metadata } from 'next';

import { PageHeader } from '@/components/shared/page-header';
import { listStoreDeliverySettings } from '@/features/store-delivery/server';
import { StoreDeliveryStoreList } from '@/features/store-delivery/ui/components/store-delivery-store-list';
import { requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Delivery charges' };

/**
 * Delivery charges are configured per store; this page picks the store.
 * Lives under the Orders navigation group — the global settings navigation
 * deliberately stays out of this page.
 */
export default async function DeliveryChargePage() {
  await requirePermission('store.settings.view');
  const stores = await listStoreDeliverySettings();

  return (
    <div className="space-y-5">
      <PageHeader
        title="Delivery charges"
        description="Each store owns its default delivery charge and district groups. Normal orders and every connected storefront quote from the same rules."
        breadcrumbs={[{ label: 'Orders' }, { label: 'Delivery charges' }]}
      />
      <StoreDeliveryStoreList stores={stores} />
    </div>
  );
}
