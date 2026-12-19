'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { setPaymentOrderIncludedAction } from '@/features/payments/server/actions';

type InclusionButtonProps = {
  paymentId: string;
  associationId: string;
  orderCode: string;
  isIncluded: boolean;
};

/** Changes only whether an existing exact match contributes to payment totals. */
function PaymentOrderInclusionButton({ paymentId, associationId, orderCode, isIncluded }: InclusionButtonProps) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const nextIncluded = !isIncluded;
  const verb = nextIncluded ? 'include' : 'remove';

  const updateInclusion = async (reason: string) => {
    setPending(true);
    const response = await setPaymentOrderIncludedAction({
      paymentId,
      associationId,
      isIncluded: nextIncluded,
      reason,
      confirmed: true,
    });
    setPending(false);
    if (!response.ok) {
      toast.error(response.error);
      return;
    }
    toast.success(nextIncluded
      ? `${orderCode} added back to this payment's financial totals.`
      : `${orderCode} excluded from this payment's financial totals; its match was kept.`);
    setOpen(false);
    router.refresh();
  };

  return (
    <>
      <Button
        size="sm"
        variant={nextIncluded ? 'outline' : 'ghost'}
        className={!nextIncluded ? 'text-destructive hover:text-destructive' : undefined}
        onClick={() => setOpen(true)}
      >
        {nextIncluded ? 'Re-add' : 'Remove'}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`${nextIncluded ? 'Re-add' : 'Remove'} ${orderCode} ${nextIncluded ? 'to' : 'from'} payment totals?`}
        description={nextIncluded
          ? 'This restores the order to Orders Collected, Orders Received, and payment P/L. The original exact consignment match remains unchanged.'
          : 'This excludes the order from Orders Collected, Orders Received, and payment P/L. Its association, consignment ID, matching information, and settled status remain unchanged, including after resync.'}
        effects={
          <ul className="list-disc space-y-1 pl-4 text-xs">
            <li>The order and payment association are never deleted or marked unmatched.</li>
            <li>Accounted payments are locked; reverse the Accounting Batch first if a correction is required.</li>
            <li>The reason and actor are recorded in the payment audit history.</li>
          </ul>
        }
        confirmLabel={nextIncluded ? 'Re-add to payment totals' : 'Remove from payment totals'}
        cancelLabel="Cancel"
        tone={nextIncluded ? 'default' : 'destructive'}
        requireReason
        reasonLabel={`Reason to ${verb}`}
        reasonPlaceholder="Describe the reconciliation decision (5+ characters)"
        loading={pending}
        onConfirm={(reason) => void updateInclusion(reason)}
      />
    </>
  );
}

export function RemovePaymentOrderButton(props: Omit<InclusionButtonProps, 'isIncluded'>) {
  return <PaymentOrderInclusionButton {...props} isIncluded />;
}

export function ReAddPaymentOrderButton(props: Omit<InclusionButtonProps, 'isIncluded'>) {
  return <PaymentOrderInclusionButton {...props} isIncluded={false} />;
}
