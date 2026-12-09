'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Link2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { StatusBadge } from '@/components/shared/status-badge';
import { allocatePaymentAction, unallocatePaymentAction } from '@/features/payments/actions';
import { formatMoney } from '@/lib/money';

export type MatchableOrder = {
  id: string;
  code: string;
  customerName: string | null;
  courierStatus: string;
  settlementStatus: string;
  openAmount: string;
};

/**
 * Matches an order to a courier payment batch. The dialog offers the order's open
 * amount by default because that is what closes it; a smaller number records a
 * partial match and leaves the order IN_PAYMENT.
 */
export function AllocateDialog({ paymentId, paymentOpen, orders }: { paymentId: string; paymentOpen: string; orders: MatchableOrder[] }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [orderId, setOrderId] = React.useState('');
  const [amount, setAmount] = React.useState('');
  const [note, setNote] = React.useState('');
  const [pending, startTransition] = React.useTransition();
  const selected = orders.find((order) => order.id === orderId) ?? null;
  const remaining = Number(paymentOpen);

  const pickOrder = (value: string) => {
    setOrderId(value);
    const order = orders.find((candidate) => candidate.id === value);
    if (order) {
      const suggested = Math.min(Number(order.openAmount), Number.isFinite(remaining) ? remaining : Number(order.openAmount));
      setAmount(suggested > 0 ? suggested.toFixed(2) : '0.00');
    }
  };

  const submit = () => {
    if (!orderId) {
      toast.error('Choose an order to match.');
      return;
    }
    startTransition(async () => {
      const result = await allocatePaymentAction({ paymentId, orderId, amount, note });
      if (result.ok) {
        toast.success('Order matched to this payment.');
        setOpen(false);
        setOrderId('');
        setAmount('');
        setNote('');
        router.refresh();
      } else {
        toast.error(result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] ?? result.error : result.error);
      }
    });
  };

  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)} disabled={orders.length === 0}>
        <Link2 className="size-4" /> Match an order
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Match an order</DialogTitle>
            <DialogDescription>
              {formatMoney(paymentOpen)} of this batch is still unmatched. Matching never changes the order&apos;s delivery status — only its settlement.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="space-y-1.5">
              <Label>Order</Label>
              <Select value={orderId} onValueChange={pickOrder}>
                <SelectTrigger>
                  <SelectValue placeholder={orders.length === 0 ? 'No delivered orders waiting' : 'Choose a delivered order'} />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  {orders.map((order) => (
                    <SelectItem key={order.id} value={order.id}>
                      <span className="font-mono text-xs">{order.code}</span> · {order.customerName ?? 'Customer'} · {formatMoney(order.openAmount)} open
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {selected ? (
              <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted/40 p-2 text-xs">
                <span className="font-medium">{selected.customerName ?? 'Customer'}</span>
                <StatusBadge status={selected.courierStatus} />
                <StatusBadge status={selected.settlementStatus} />
                <span className="text-muted-foreground">open {formatMoney(selected.openAmount)}</span>
              </div>
            ) : null}
            <div className="space-y-1.5">
              <Label htmlFor="match-amount">Amount matched</Label>
              <Input id="match-amount" value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" placeholder="0.00" />
              <p className="text-xs text-muted-foreground">Leave it at the open amount to settle the order completely.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="match-note">Note (optional)</Label>
              <Textarea id="match-note" value={note} onChange={(event) => setNote(event.target.value)} rows={2} maxLength={500} placeholder="Statement line reference, adjustment reason…" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button onClick={submit} loading={pending} disabled={!orderId || pending}>
              Match
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Reverses a match after a courier statement correction. */
export function UnmatchButton({ associationId, orderCode }: { associationId: string; orderCode: string }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const [pending, startTransition] = React.useTransition();

  const submit = () => {
    if (reason.trim().length < 5) {
      toast.error('Give a reason (5+ characters).');
      return;
    }
    startTransition(async () => {
      const result = await unallocatePaymentAction({ associationId, reason });
      if (result.ok) {
        toast.success(`Match on ${orderCode} reversed.`);
        setOpen(false);
        setReason('');
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
  };

  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        Reverse
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Reverse the match on {orderCode}?</DialogTitle>
            <DialogDescription>
              The order returns to its previous settlement state and the amount becomes available in the batch again. The reversal is kept in the audit log.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="unmatch-reason">
              Reason <span className="text-destructive">*</span>
            </Label>
            <Textarea id="unmatch-reason" value={reason} onChange={(event) => setReason(event.target.value)} rows={3} maxLength={500} placeholder="Why is this match wrong?" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Keep match
            </Button>
            <Button variant="destructive" onClick={submit} loading={pending}>
              Reverse match
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
