'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { unallocatePaymentAction } from '@/features/payments/actions';

/** Removes a payment association only after an explicit, reasoned confirmation. */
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
    const response = await unallocatePaymentAction({ paymentId, associationId, reason, confirmed: true });
    setPending(false);
    if (!response.ok) {
      toast.error(response.error);
      return;
    }
    toast.success(`${orderCode} removed; courier-payment data on the order was cleared.`);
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
        title={`Remove ${orderCode} from this payment?`}
        description="This is a financial reconciliation change. The association will be deactivated and kept in history; the active link and courier-derived figures will be cleared from the order."
        effects={
          <ul className="list-disc space-y-1 pl-4 text-xs">
            <li>The order returns to its unpaid/partially-paid settlement based on any customer advance.</li>
            <li>Courier collected amount and courier delivery, COD, other, and return deductions are cleared from the order. The customer delivery charge remains unchanged.</li>
            <li>This explicit removal will not be recreated by automatic payment resync.</li>
          </ul>
        }
        confirmLabel="Remove order from payment"
        cancelLabel="Keep association"
        tone="destructive"
        requireReason
        reasonLabel="Reason for removal"
        reasonPlaceholder="Explain the courier statement correction (5+ characters)"
        loading={pending}
        onConfirm={(reason) => void remove(reason)}
      />
    </>
  );
}
