import type { Metadata } from 'next';
import { PackageCheck } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { PageHeader } from '@/components/shared/page-header';
import { RackPageHeader, type RackSectionKey } from '@/features/inventory/ui/components//rack-page-header';
import { ReadyParcelWorkspace } from '@/features/inventory/ui/components//ready-parcel-workspace';
import { getRackStoreSelection } from '@/features/inventory/application/queries/rack-queries';
import { getReadyParcelPageData } from '@/features/inventory/application/ready-parcel';
import { requireUser, getStoreContext } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'Ready Parcel' };

export default async function ReadyParcelPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const canView = user.isAdministrator || user.permissions.has('inventory.ready_parcel.view');
  if (!canView) {
    return <div className="space-y-4"><PageHeader title="Ready Parcel" /><EmptyState icon={PackageCheck} title="No Ready Parcel access" description="Ask an administrator for permission to view parcel batches and history." /></div>;
  }
  const context = await getStoreContext();
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const selection = await getRackStoreSelection(user, context, first('store'));
  const storeId = selection.storeId;
  if (!storeId || !selection.store) {
    return <div className="space-y-4"><PageHeader title="Ready Parcel" /><EmptyState icon={PackageCheck} title="No accessible stores" description="Assign this account to an active store before opening Ready Parcel batches." /></div>;
  }

  const data = await getReadyParcelPageData(user, storeId, first('batch') || null);
  const availableSections: RackSectionKey[] = [];
  if (user.isAdministrator || user.permissions.has('inventory.racks.view') || user.permissions.has('inventory.racks.manage')) availableSections.push('list');
  if (user.isAdministrator || user.permissions.has('inventory.racks.transfer')) availableSections.push('transfer');
  if (user.isAdministrator || user.permissions.has('inventory.racks.view') || user.permissions.has('inventory.racks.in') || user.permissions.has('inventory.racks.out')) availableSections.push('pending');
  availableSections.push('ready-parcel');
  const canStart = user.isAdministrator || user.permissions.has('inventory.ready_parcel.start');
  const canUpdate = user.isAdministrator || user.permissions.has('inventory.ready_parcel.update');
  const canConfirm = (user.isAdministrator || user.permissions.has('inventory.ready_parcel.confirm')) && (user.isAdministrator || user.permissions.has('inventory.racks.out'));
  const canDiscard = user.isAdministrator || user.permissions.has('inventory.ready_parcel.discard');

  return (
    <div className="space-y-4">
      <RackPageHeader
        title="Ready Parcel"
        description={`${selection.store.name} · prepare a persistent parcel batch from the selected store’s Ready-to-dispatch orders. Packaging reduces physical rack quantities; ledger stock remains Booked until courier dispatch.`}
        active="ready-parcel"
        stores={selection.stores}
        storeId={storeId}
        availableSections={availableSections}
      />
      <ReadyParcelWorkspace
        storeId={storeId}
        data={data}
        canStart={canStart}
        canUpdate={canUpdate}
        canConfirm={canConfirm}
        canDiscard={canDiscard}
      />
    </div>
  );
}
