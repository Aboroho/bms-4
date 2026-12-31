import type { Metadata } from 'next';

import { PageHeader } from '@/components/shared/page-header';
import { SectionTabs } from '@/components/shared/section-tabs';
import { EmptyState } from '@/components/ui/empty-state';
import { Boxes } from 'lucide-react';
import { RackLabelsClient } from '@/features/inventory/ui/components/rack-labels-client';
import { listRackLabelStores, rackLabelStoreIds } from '@/features/inventory/server';
import { getPrintDocumentSettings } from '@/features/pos/server';
import { can, requireStorePermissionAnywhere } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Rack labels' };

/**
 * Rack label printing.
 *
 * Racks are listed from the whole database — every store the caller holds
 * `inventory.racks.view` in, not just the selected store — while the search,
 * pagination and the entire "Select all" resolution run on the server.
 * Printing needs rack-VIEW permission only; the Settings tab is a settings
 * control and only exists for users who hold the printing settings view
 * permission (the settings workspace re-checks it).
 */
export default async function RackLabelsPage() {
  const user = await requireStorePermissionAnywhere('inventory.racks.view');
  const storeIds = await rackLabelStoreIds(user);
  const settings = await getPrintDocumentSettings('rack-label');
  const stores = await listRackLabelStores(user);
  const canViewSettings = user.isSuperAdmin || can(user, 'printing.settings.view');

  return (
    <div className="space-y-5">
      <PageHeader
        title="Rack labels"
        description="Select racks from every store you can view, choose how many sheets to fill, and print one RACK-number label per rack."
        breadcrumbs={[{ label: 'Inventory' }, { label: 'Racks', href: '/inventory/racks' }, { label: 'Rack labels' }]}
      />
      <SectionTabs
        label="Rack label sections"
        items={[
          { href: '/inventory/rack-labels', label: 'Rack labels' },
          ...(canViewSettings ? [{ href: '/settings/printing?document=rack-label', label: 'Settings' }] : []),
        ]}
      />
      {storeIds.length === 0 ? (
        <EmptyState icon={Boxes} title="No rack access" description="Ask an administrator for rack view permission in at least one store." />
      ) : (
        <RackLabelsClient settings={settings} stores={stores} />
      )}
    </div>
  );
}
