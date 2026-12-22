import type { Metadata } from 'next';
import Link from 'next/link';

import { PageHeader } from '@/components/shared/page-header';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import { ArrowLeftRight } from 'lucide-react';
import { TransferForm } from '@/features/inventory/ui/components//transfer-form';
import { can, requirePermission } from '@/lib/auth/authorize';
import { getStoreContext } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'New transfer' };

export default async function NewTransferPage() {
  await requirePermission('transfers.create');
  const context = await getStoreContext();
  const stores = context.stores.map((store) => ({ id: store.id, name: store.name }));
  const defaultFromStoreId = context.isAllStores ? '' : context.activeStoreId;

  return (
    <div className="space-y-4">
      <PageHeader
        title="New transfer"
        description="Stock moves between two branches. Posting moves it immediately, in one transaction."
        breadcrumbs={[{ label: 'Transfers', href: '/transfers' }, { label: 'New' }]}
      />
      {stores.length < 2 ? (
        <EmptyState
          icon={ArrowLeftRight}
          title="A transfer needs two stores"
          description="You can only move stock between stores you have access to. Ask an administrator for access to the other branch first."
          action={
            <Button asChild variant="outline">
              <Link href="/transfers">Back to transfers</Link>
            </Button>
          }
        />
      ) : (
        <TransferForm stores={stores} defaultFromStoreId={defaultFromStoreId} />
      )}
    </div>
  );
}
