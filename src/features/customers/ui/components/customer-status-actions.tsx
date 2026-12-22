'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Archive, RotateCcw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { archiveCustomerAction, deleteCustomerAction, restoreCustomerAction } from '@/features/customers/server/actions';
import { can } from '@/lib/auth/authorize';

/**
 * Archive, restore and delete for one customer (spec 6.6). Deleting is only
 * offered when there is no order history — otherwise the record has to be
 * archived so the orders keep a parent that explains where the money came from.
 */
export function CustomerStatusActions({
  customer,
  hasOrders,
  canArchive,
  canRestore,
  canDelete,
}: {
  customer: { id: string; name: string; status: string };
  hasOrders: boolean;
  canArchive: boolean;
  canRestore: boolean;
  canDelete: boolean;
}) {
  const router = useRouter();
  const [archiveOpen, setArchiveOpen] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [pending, setPending] = React.useState(false);

  const archived = customer.status === 'ARCHIVED';

  const archive = async (reason: string) => {
    setPending(true);
    const result = await archiveCustomerAction({ id: customer.id, reason });
    setPending(false);
    if (result.ok) {
      toast.success('Customer archived.');
      setArchiveOpen(false);
      router.refresh();
      return;
    }
    toast.error(result.error);
  };

  const remove = async (reason: string) => {
    setPending(true);
    const result = await deleteCustomerAction({ id: customer.id, reason });
    setPending(false);
    if (result.ok) {
      toast.success('Customer deleted.');
      router.push('/customers');
      return;
    }
    toast.error(result.error);
  };

  const restore = async () => {
    setPending(true);
    const result = await restoreCustomerAction({ id: customer.id });
    setPending(false);
    if (result.ok) {
      toast.success('Customer restored.');
      router.refresh();
      return;
    }
    toast.error(result.error);
  };

  if (archived && canRestore) {
    return (
      <Button variant="success" size="sm" onClick={restore} disabled={pending}>
        <RotateCcw className="size-4" /> Restore
      </Button>
    );
  }

  if (archived) return null;

  return (
    <>
      {canArchive ? (
        <Button variant="destructive-outline" size="sm" onClick={() => setArchiveOpen(true)} disabled={pending}>
          <Archive className="size-4" /> Archive
        </Button>
      ) : null}
      {canDelete ? (
        <span title={hasOrders ? 'Has transaction history. Archive instead.' : 'Delete this customer'}>
          <Button
            variant="outline"
            size="sm"
            className="text-destructive"
            disabled={hasOrders || pending}
            onClick={() => setDeleteOpen(true)}
          >
            <Trash2 className="size-4" /> Delete
          </Button>
        </span>
      ) : null}
      {hasOrders && canDelete ? (
        <span className="self-center text-xs text-muted-foreground">Has transaction history. Archive instead.</span>
      ) : null}

      <ConfirmDialog
        open={archiveOpen}
        onOpenChange={setArchiveOpen}
        title={`Archive ${customer.name}?`}
        description="The customer is hidden from the default list and from the phone match dialog. Orders are untouched and an administrator can restore the profile."
        confirmLabel="Archive customer"
        requireReason
        loading={pending}
        onConfirm={(reason) => {
          void archive(reason);
        }}
      />
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`Delete ${customer.name}?`}
        description="This customer has no orders, so the record can be removed permanently."
        confirmLabel="Delete customer"
        requireReason
        loading={pending}
        onConfirm={(reason) => {
          void remove(reason);
        }}
      />
    </>
  );
}
