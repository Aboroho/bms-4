'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { cancelExchangeOrderAction } from '@/features/returns/actions';

/**
 * Cancel an exchange order (spec 10.4).
 *
 * Cancelling before delivery hands the linked original quantities back to
 * Delivered. If the returned goods already came back, the receipt is reversed
 * first — but only while they are still in Pending Inspection.
 */
export function CancelExchangeOrderButton({ exchangeOrderId, orderCode }: { exchangeOrderId: string; orderCode: string }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const [pending, startTransition] = React.useTransition();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await cancelExchangeOrderAction({ exchangeOrderId, reason });
      if (result.ok) {
        toast.success(`${orderCode} cancelled — the original units are Delivered again.`);
        setOpen(false);
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
  };

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <X className="size-4" /> Cancel exchange
      </Button>
      <Dialog open={open} onOpenChange={(next) => { if (!next) setOpen(false); }}>
        {/* @mobile-ok short dialog: a handful of controls, readable at phone width */}
        <DialogContent className="sm:max-w-md">
          <form onSubmit={submit}>
            <DialogHeader>
              <DialogTitle>Cancel {orderCode}?</DialogTitle>
              <DialogDescription>
                The linked original quantities return to Delivered. If the original goods already came back, that receipt is reversed — this is only
                possible while they are still in Pending Inspection.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5 py-4">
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
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
                Keep it
              </Button>
              <Button type="submit" variant="destructive" loading={pending} disabled={reason.trim().length < 5}>
                Cancel exchange
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
