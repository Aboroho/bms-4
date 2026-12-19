'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Textarea } from '@/components/ui/textarea';
import { allocateDeductionAction } from '@/features/payments/actions';

/**
 * Allocate an aggregate deduction to one order (spec 12.4).
 *
 * Couriers that report only a batch-level total leave the money unattributed;
 * this dialog is how a human with payments.match assigns it, never the sync.
 */
export function AllocateDeductionDialog({ paymentId, orders, unallocated }: { paymentId: string; orders: Array<{ id: string; code: string }>; unallocated: string }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [orderId, setOrderId] = React.useState(orders[0]?.id ?? '');
  const [amount, setAmount] = React.useState('');
  const [reason, setReason] = React.useState('');
  const [pending, setPending] = React.useState(false);

  const submit = async () => {
    setPending(true);
    const response = await allocateDeductionAction({ paymentId, orderId, amount, reason: reason.trim() });
    setPending(false);
    if (!response.ok) {
      toast.error(response.error);
      return;
    }
    toast.success('Deduction allocated.');
    setOpen(false);
    setAmount('');
    setReason('');
    router.refresh();
  };

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)} disabled={orders.length === 0 || Number(unallocated) <= 0}>
        Allocate deduction
      </Button>
      <ResponsiveDialog mobileDefaultHeight={0.62}
        open={open}
        onOpenChange={setOpen}
        title="Allocate a deduction"
        description={`Attach part of the unallocated ${unallocated} to the order that actually cost it. The allocation cannot exceed what is left.`}
        maxWidth="sm:max-w-md"
        contentClassName="space-y-3"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="button" onClick={submit} loading={pending} disabled={pending || !amount || reason.trim().length < 5}>
              Allocate
            </Button>
          </>
        }
      >
        <div className="space-y-1">
          <label htmlFor="deduction-order" className="text-xs font-medium">
            Order
          </label>
          <select id="deduction-order" value={orderId} onChange={(event) => setOrderId(event.target.value)} className="h-10 w-full rounded-md border bg-transparent px-2 text-sm">
            {orders.map((order) => (
              <option key={order.id} value={order.id}>
                {order.code}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor="deduction-amount" className="text-xs font-medium">
            Amount
          </label>
          <input
            id="deduction-amount"
            inputMode="decimal"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            className="h-10 w-full rounded-md border bg-transparent px-2 text-right text-sm tabular-nums"
            placeholder="0.00"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="deduction-reason" className="text-xs font-medium">
            Reason <span className="text-destructive">*</span>
          </label>
          <Textarea id="deduction-reason" rows={2} value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} />
        </div>
      </ResponsiveDialog>
    </>
  );
}
