'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { deleteOrderAction } from '@/features/orders/actions';

/**
 * Permanent deletion of a cancelled order.
 *
 * Cancelling and reopening live in the order-actions menu, because they are
 * ordinary transitions that move lines. Deleting is the one operation that
 * removes history, so it is kept apart, requires a reason, and is only offered
 * for a cancelled order whose stock trail is clean — the service refuses
 * anything else rather than silently dropping ledger rows.
 */
export function OrderLifecycleActions({
  orderId,
  code,
  derivedStatus,
  canDelete,
}: {
  orderId: string;
  code: string;
  derivedStatus: string;
  canDelete: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();

  if (!canDelete || derivedStatus !== 'CANCELLED') return null;

  const remove = () => {
    startTransition(async () => {
      const result = await deleteOrderAction({ orderId });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(`${code} deleted`);
      router.push('/orders');
      router.refresh();
    });
  };

  return (
    <>
      <Button variant="destructive-outline" size="sm" onClick={() => setOpen(true)}>
        <Trash2 className="size-4" /> Delete
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Delete ${code}?`}
        description="This permanently removes the order and its cancelled lines. The stock it released stays in the movement ledger. This cannot be undone."
        confirmLabel="Delete order"
        onConfirm={remove}
        loading={pending}
        requireReason
        reasonLabel="Why is this order being deleted?"
      />
    </>
  );
}
