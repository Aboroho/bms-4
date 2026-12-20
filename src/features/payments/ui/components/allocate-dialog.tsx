'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { removePaymentOrderAction } from '@/features/payments/server/actions';

/**
 * Removes a matched order from a courier payment.
 *
 * The association is deactivated, never deleted, so the match history stays
 * visible. Only this provider payment's courier money is withdrawn; the order,
 * its other collections, other providers' records and its payment-batch
 * membership are untouched.
 */
export function RemovePaymentOrderButton({
  paymentId,
  associationId,
  orderCode,
}: {
  paymentId: string;
  associationId: string;
  orderCode: string;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, setPending] = React.useState(false);

  const remove = async (reason: string) => {
    setPending(true);
    const response = await removePaymentOrderAction({
      paymentId,
      associationId,
      reason,
      confirmed: true,
    });
    setPending(false);
    if (!response.ok) {
      toast.error(response.error);
      return;
    }
    toast.success(`${orderCode} removed from this courier payment. The order and its payment batch are unchanged.`);
    setOpen(false);
    router.refresh();
  };

  return (
    <>
      <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setOpen(true)}>
        Remove
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Remove ${orderCode} from this courier payment?`}
        description="The order stops counting toward this payment's collected, charges and net received."
        effects={
          <ul className="list-disc space-y-1 pl-4 text-xs">
            <li>The match is kept as history with its actor, time and reason; it stops counting as an active match.</li>
            <li>Only this courier payment&apos;s records are withdrawn: the order, its manual/online collections, other providers&apos; records and its payment-batch membership stay untouched.</li>
            <li>A later courier resync will not automatically re-add the removed match.</li>
          </ul>
        }
        confirmLabel="Remove from this payment"
        cancelLabel="Cancel"
        tone="destructive"
        requireReason
        reasonLabel="Reason to remove"
        reasonPlaceholder="Describe the reconciliation decision (5+ characters)"
        loading={pending}
        onConfirm={(reason) => void remove(reason)}
      />
    </>
  );
}
