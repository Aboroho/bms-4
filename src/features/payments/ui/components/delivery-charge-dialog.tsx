'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { addDeliveryChargeAction } from '@/features/payments/server/actions';
import { can } from '@/lib/auth/authorize';

/**
 * Records the delivery charge the courier did not report.
 *
 * The value is provisional: a later authoritative courier response replaces it
 * on the same charge row and records the override. The modal is only offered
 * while no courier-reported delivery charge exists.
 */
export function AddDeliveryChargeButton({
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
  const [amount, setAmount] = React.useState('');
  const [note, setNote] = React.useState('');
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) {
      setAmount('');
      setNote('');
      setError(null);
    }
  }, [open]);

  const validAmount = /^\d+(\.\d{1,2})?$/.test(amount.trim()) && Number(amount) > 0;

  const save = async () => {
    if (!validAmount) {
      setError('Enter an amount greater than zero with up to 2 decimals.');
      return;
    }
    setPending(true);
    const response = await addDeliveryChargeAction({
      paymentId,
      associationId,
      amount: amount.trim(),
      note: note.trim() ? note.trim() : null,
      confirmed: true,
    });
    setPending(false);
    if (!response.ok) {
      setError(response.error);
      toast.error(response.error);
      return;
    }
    toast.success(`Delivery charge saved for ${orderCode}. It will be replaced if the courier reports its own charge.`);
    setOpen(false);
    router.refresh();
  };

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        Add delivery charge
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add delivery charge · {orderCode}</DialogTitle>
            <DialogDescription>
              The courier did not report a delivery charge for this consignment. Enter it so the COD charge and net received can be calculated.
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor={`delivery-charge-${associationId}`}>Delivery charge</Label>
              <Input
                id={`delivery-charge-${associationId}`}
                inputMode="decimal"
                placeholder="0.00"
                value={amount}
                aria-invalid={amount.length > 0 && !validAmount}
                onChange={(event) => setAmount(event.target.value)}
              />
              {amount.length > 0 && !validAmount ? (
                <p className="text-xs text-destructive">Enter an amount greater than zero with up to 2 decimals.</p>
              ) : null}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`delivery-note-${associationId}`}>Note (optional)</Label>
              <Textarea
                id={`delivery-note-${associationId}`}
                value={note}
                maxLength={500}
                rows={2}
                placeholder="Why are you entering this charge?"
                onChange={(event) => setNote(event.target.value)}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Provisional value. A later courier response with its own delivery charge replaces it, keeps the history and recalculates this payment and the order&apos;s payment batch.
            </p>
            {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
                Cancel
              </Button>
              <Button type="submit" disabled={pending || !validAmount}>
                {pending ? 'Saving…' : 'Save charge'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
