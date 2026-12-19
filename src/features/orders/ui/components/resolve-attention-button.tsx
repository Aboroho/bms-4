'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { CheckCircle2 } from 'lucide-react';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { resolveDeliveryAttentionAction } from '@/features/orders/server/actions';

export function ResolveAttentionButton({ orderId, canResolve }: { orderId: string; canResolve: boolean }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const [pending, startTransition] = React.useTransition();
  if (!canResolve) return null;

  const submit = () => {
    if (reason.trim().length < 5) {
      toast.error('Provide a resolution reason of at least 5 characters.');
      return;
    }
    startTransition(async () => {
      const result = await resolveDeliveryAttentionAction({ orderId, reason: reason.trim() });
      if (result.ok) {
        toast.success('Delivery attention resolved.');
        setOpen(false);
        setReason('');
        router.refresh();
      } else toast.error(result.error);
    });
  };

  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
        <CheckCircle2 className="size-3.5" /> Resolve attention
      </Button>
      <ResponsiveDialog mobileDefaultHeight={0.58}
        open={open}
        onOpenChange={setOpen}
        title="Resolve delivery attention"
        description="Record why the courier delivery discrepancy has been reviewed. This does not change order, courier, or line-item statuses."
        maxWidth="sm:max-w-md"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>Cancel</Button>
            <Button type="button" onClick={submit} loading={pending} disabled={reason.trim().length < 5}>Resolve attention</Button>
          </>
        }
      >
        <div className="space-y-1.5 py-4">
          <label htmlFor="attention-resolution" className="text-xs font-medium">Resolution reason (required)</label>
          <Textarea id="attention-resolution" value={reason} onChange={(event) => setReason(event.target.value)} rows={4} maxLength={500} placeholder="Describe the review or reconciliation performed." />
        </div>
      </ResponsiveDialog>
    </>
  );
}
