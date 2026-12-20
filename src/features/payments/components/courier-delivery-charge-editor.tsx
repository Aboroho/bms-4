'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { updateOrderCourierDeliveryChargeAction } from '@/features/payments/actions';

type Props = {
  orderId: string;
  orderCode: string;
  value: string | null;
  disabled?: boolean;
  compact?: boolean;
};

/** Edits only the order's courier delivery charge; collection and payment charges are untouched. */
export function CourierDeliveryChargeEditor({ orderId, orderCode, value, disabled = false, compact = false }: Props) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [amount, setAmount] = React.useState(value ?? '');
  const [reason, setReason] = React.useState('');
  const [pending, setPending] = React.useState(false);

  const startEditing = () => {
    setAmount(value ?? '');
    setReason('');
    setOpen(true);
  };

  const save = async () => {
    setPending(true);
    const result = await updateOrderCourierDeliveryChargeAction({ orderId, deliveryCharge: amount, reason });
    setPending(false);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    setOpen(false);
    toast.success(result.data.changed ? `Courier delivery charge saved for ${orderCode}.` : 'That delivery charge is already recorded.');
    router.refresh();
  };

  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={startEditing} disabled={disabled}>
        {value === null ? 'Add charge' : compact ? 'Edit' : 'Edit charge'}
      </Button>
      <Dialog open={open} onOpenChange={(next) => (!pending ? setOpen(next) : undefined)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{value === null ? 'Add courier delivery charge' : 'Edit courier delivery charge'}</DialogTitle>
            <DialogDescription>
              {orderCode} · This changes only the individual order’s courier delivery charge. Enter 0.00 if the courier charged nothing; COD and collected amounts are not editable here.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor={`courier-delivery-charge-${orderId}`}>Courier delivery charge</Label>
              <Input
                id={`courier-delivery-charge-${orderId}`}
                type="number"
                min="0"
                step="0.01"
                inputMode="decimal"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                placeholder="0.00"
                disabled={pending}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`courier-delivery-charge-reason-${orderId}`}>Audit note (optional)</Label>
              <Input
                id={`courier-delivery-charge-reason-${orderId}`}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={500}
                placeholder="Why was this charge added or corrected?"
                disabled={pending}
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>Cancel</Button>
            <Button type="button" onClick={save} loading={pending} disabled={pending || amount.trim() === ''}>Save charge</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
