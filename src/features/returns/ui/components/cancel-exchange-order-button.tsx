'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Input } from '@/components/ui/input';
import { cancelExchangeOrderAction } from '@/features/returns/server/actions';

/**
 * Cancel an exchange order (spec 10.4), controlled from the order action bar's
 * overflow menu.
 *
 * Cancelling before dispatch releases replacement reservations and hands the
 * linked original quantities back to Delivered. A courier booking is preserved
 * and must be cancelled separately. Once original goods have been received, the
 * exchange is final and cancellation is blocked. The server action re-checks
 * the state and permissions itself.
 */
export function CancelExchangeOrderDialog({
  exchangeOrderId,
  orderCode,
  open,
  onOpenChange,
}: {
  exchangeOrderId: string;
  orderCode: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const [reason, setReason] = React.useState('');
  const [pending, startTransition] = React.useTransition();
  const formId = React.useId();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await cancelExchangeOrderAction({ exchangeOrderId, reason });
      if (result.ok) {
        toast.success(`${orderCode} cancelled — replacement stock was released and linked originals are Delivered again.`);
        setReason('');
        onOpenChange(false);
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
  };

  return (
    <ResponsiveDialog mobileDefaultHeight={0.58}
      open={open}
      onOpenChange={(next) => {
        if (!next) setReason('');
        onOpenChange(next);
      }}
      title={`Cancel ${orderCode}?`}
      description="Replacement reservations will be released and pending linked original quantities will return to Delivered. Any courier booking is left active for separate cancellation. This workflow is unavailable after replacement dispatch or original-goods receipt."
      footer={
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            Keep it
          </Button>
          <Button form={formId} type="submit" variant="destructive" loading={pending} disabled={reason.trim().length < 5}>
            Cancel exchange
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="space-y-1.5">
        <label htmlFor="cancel-exchange-order-reason" className="text-xs font-medium">
          Reason
        </label>
        <Input
          id="cancel-exchange-order-reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          minLength={5}
          maxLength={500}
          required
          placeholder="Why is this exchange being cancelled?"
        />
      </form>
    </ResponsiveDialog>
  );
}
