import type { Metadata } from 'next';
import { ArrowLeftRight } from 'lucide-react';
import { requireUser, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { EmptyState } from '@/components/ui/empty-state';
import { getRackStoreSelection, listRackOptions, listRackTransferItems, parseRackPageNumber } from '@/features/inventory/application/queries/rack-queries';
import { RackTransferWorkspace } from '@/features/inventory/ui/components//rack-transfer-workspace';
import type { RackSectionKey } from '@/features/inventory/ui/components//rack-page-header';

export const metadata: Metadata = { title: 'Rack transfer' };
const PAGE_SIZE = 20;

export default async function RackTransferPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  if (!user.isAdministrator && !user.permissions.has('inventory.racks.transfer')) {
    return <div className="space-y-4"><PageHeader title="Rack transfer" breadcrumbs={[{ label: 'Catalog', href: '/inventory' }, { label: 'Racks', href: '/inventory/racks' }, { label: 'Rack transfer' }]} /><EmptyState icon={ArrowLeftRight} title="No rack-transfer access" description="Ask an administrator to grant permission to move stock between racks." /></div>;
  }
  const context = await getStoreContext();
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const selection = await getRackStoreSelection(user, context, first('store'));
  const storeId = selection.storeId;
  if (!storeId || !selection.store) {
    return <div className="space-y-4"><PageHeader title="Rack transfer" /><EmptyState title="No accessible stores" description="Assign this account to an active store before opening rack transfer." /></div>;
  }
  const racks = await listRackOptions(user, storeId, ['inventory.racks.transfer']);
  const rackAId = racks.some((rack) => rack.id === first('rackA')) ? first('rackA') : racks[0]?.id ?? '';
  const rackBId = racks.some((rack) => rack.id === first('rackB') && first('rackB') !== rackAId) ? first('rackB') : racks.find((rack) => rack.id !== rackAId)?.id ?? '';
  const q = first('q').trim();
  const page = parseRackPageNumber(first('page'));
  const initial = rackAId && rackBId
    ? await listRackTransferItems(user, { storeId, rackAId, rackBId, q, page, pageSize: PAGE_SIZE })
    : { rows: [], total: 0 };
  const availableSections: RackSectionKey[] = ['transfer'];
  if (user.isAdministrator || user.permissions.has('inventory.racks.view') || user.permissions.has('inventory.racks.manage')) availableSections.push('list');
  if (user.isAdministrator || user.permissions.has('inventory.racks.view') || user.permissions.has('inventory.racks.in') || user.permissions.has('inventory.racks.out')) availableSections.push('pending');
  if (user.isAdministrator || user.permissions.has('inventory.ready_parcel.view')) availableSections.push('ready-parcel');

  return (
    <RackTransferWorkspace
      key={storeId}
      store={selection.store}
      stores={selection.stores}
      availableSections={availableSections}
      racks={racks}
      initialRackAId={rackAId}
      initialRackBId={rackBId}
      initialRows={initial.rows}
      initialTotal={initial.total}
      initialQuery={q}
      initialPage={page}
    />
  );
}
