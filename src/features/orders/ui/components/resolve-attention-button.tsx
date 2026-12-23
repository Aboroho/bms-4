'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { resolveDeliveryAttentionAction } from '@/features/orders/server/actions';

/**
 * Resolves the delivery-attention flag, controlled from the order action bar's
 * overflow menu. The server action keeps its own permission and state checks.
 */
export function ResolveAttentionDialog({
  orderId,
  open,
  onOpenChange,
}: {
  orderId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const [reason, setReason] = React.useState('');
  const [pending, startTransition] = React.useTransition();

  const submit = () => {
    if (reason.trim().length < 5) {
      toast.error('Provide a resolution reason of at least 5 characters.');
      return;
    }
    startTransition(async () => {
      const result = await resolveDeliveryAttentionAction({ orderId, reason: reason.trim() });
      if (result.ok) {
        toast.success('Delivery attention resolved.');
        setReason('');
        onOpenChange(false);
        router.refresh();
      } else toast.error(result.error);
    });
  };

  return (
    <ResponsiveDialog mobileDefaultHeight={0.58}
      open={open}
      onOpenChange={(next) => {
        if (!next) setReason('');
        onOpenChange(next);
      }}
      title="Resolve delivery attention"
      description="Record why the courier delivery discrepancy has been reviewed. This does not change order, courier, or line-item statuses."
      maxWidth="sm:max-w-md"
      footer={
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
          <Button type="button" onClick={submit} loading={pending} disabled={reason.trim().length < 5}>Resolve attention</Button>
        </>
      }
    >
      <div className="space-y-1.5 py-4">
        <label htmlFor="attention-resolution" className="text-xs font-medium">Resolution reason (required)</label>
        <Textarea id="attention-resolution" value={reason} onChange={(event) => setReason(event.target.value)} rows={4} maxLength={500} placeholder="Describe the review or reconciliation performed." />
      </div>
    </ResponsiveDialog>
  );
}
