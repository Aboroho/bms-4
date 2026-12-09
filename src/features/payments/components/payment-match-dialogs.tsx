'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { AlertTriangle, Check, Link2, Loader2, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { allocateDeductionAction, matchOrderToPaymentAction } from '@/features/payments/actions';
import { searchOrdersForPaymentAction } from '@/features/payments/actions';

type Candidate = { id: string; code: string; customerName: string; customerPhone: string | null; customerCollectable: string; settlementStatus: string };

/**
 * Match an order to a payment (spec 12.5).
 *
 * Amount differences never block matching — they surface as a warning on both
 * the payment and the order — but a reassignment is destructive to the previous
 * link, so it always needs an explicit confirmation naming the old payment.
 */
export function MatchOrderDialog({
  paymentId,
  unmatchedReference,
  trigger,
}: {
  paymentId: string;
  unmatchedReference?: string | null;
  trigger?: React.ReactNode;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [q, setQ] = React.useState('');
  const [results, setResults] = React.useState<Candidate[]>([]);
  const [searching, setSearching] = React.useState(false);
  const [selected, setSelected] = React.useState<Candidate | null>(null);
  const [conflict, setConflict] = React.useState<string | null>(null);
  const [reason, setReason] = React.useState('');
  const [pending, setPending] = React.useState(false);

  const search = React.useCallback(async (text: string) => {
    setSearching(true);
    const response = await searchOrdersForPaymentAction({ q: text });
    setSearching(false);
    if (response.ok) setResults(response.data.orders);
  }, []);

  React.useEffect(() => {
    if (!open) return;
    void search(q);
  }, [open, q, search]);

  const submit = async (replace: boolean) => {
    if (!selected) return;
    setPending(true);
    const response = await matchOrderToPaymentAction({
      paymentId,
      orderId: selected.id,
      unmatchedReference: unmatchedReference ?? null,
      replaceAssociation: replace,
      reason: reason.trim() || null,
    });
    setPending(false);
    if (!response.ok) {
      // A conflict is a question, not a failure: ask before replacing.
      if (response.code === 'CONFLICT') {
        setConflict(response.error);
        return;
      }
      toast.error(response.error);
      return;
    }
    toast.success(`${selected.code} matched${response.data.replaced ? ' (previous association replaced)' : ''}.`);
    setOpen(false);
    setSelected(null);
    setConflict(null);
    setReason('');
    router.refresh();
  };

  return (
    <>
      <span onClick={() => setOpen(true)} className="contents">
        {trigger ?? (
          <Button size="sm" variant="outline">
            <Link2 className="size-3.5" /> Match to order
          </Button>
        )}
      </span>

      <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : setOpen(false))}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Match an order</DialogTitle>
            <DialogDescription>
              {unmatchedReference
                ? `Assign the courier reference ${unmatchedReference} to an order.`
                : 'Search by order number, phone or consignment id.'}
            </DialogDescription>
          </DialogHeader>

          {conflict ? (
            <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
              <p className="flex items-center gap-2 font-medium text-destructive">
                <AlertTriangle className="size-4" /> Already linked
              </p>
              <p className="text-xs">{conflict}</p>
              <p className="text-xs text-muted-foreground">
                Replacing deactivates the previous association; it stays in the history with its date and actor.
              </p>
              <div className="flex gap-2 pt-1">
                <Button size="sm" variant="outline" onClick={() => setConflict(null)}>
                  Keep existing
                </Button>
                <Button size="sm" variant="destructive" onClick={() => submit(true)} loading={pending}>
                  Replace
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="relative">
                <Search className="absolute left-2 top-2.5 size-4 text-muted-foreground" />
                <input
                  value={q}
                  onChange={(event) => setQ(event.target.value)}
                  placeholder="Order number, phone or consignment id"
                  className="h-9 w-full rounded-md border bg-transparent pl-8 pr-2 text-sm"
                />
              </div>
              <div className="max-h-56 space-y-1 overflow-y-auto rounded-md border p-1">
                {searching ? (
                  <p className="flex items-center gap-2 p-2 text-xs text-muted-foreground">
                    <Loader2 className="size-3.5 animate-spin" /> Searching…
                  </p>
                ) : results.length === 0 ? (
                  <p className="p-2 text-xs text-muted-foreground">No delivered orders match that search.</p>
                ) : (
                  results.map((order) => (
                    <button
                      key={order.id}
                      type="button"
                      onClick={() => setSelected(order)}
                      className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent ${
                        selected?.id === order.id ? 'bg-accent' : ''
                      }`}
                    >
                      <span className="min-w-0">
                        <span className="block font-mono font-medium">{order.code}</span>
                        <span className="block truncate text-muted-foreground">{order.customerName}</span>
                      </span>
                      <span className="flex items-center gap-1.5">
                        <span className="tabular-nums">{order.customerCollectable}</span>
                        {selected?.id === order.id ? <Check className="size-3.5" /> : null}
                      </span>
                    </button>
                  ))
                )}
              </div>
              <div className="space-y-1">
                <label htmlFor="match-reason" className="text-xs font-medium">
                  Reason (optional)
                </label>
                <Textarea id="match-reason" rows={2} value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} />
              </div>
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            {!conflict ? (
              <Button onClick={() => submit(false)} loading={pending} disabled={!selected || pending}>
                Match order
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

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
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Allocate a deduction</DialogTitle>
            <DialogDescription>
              Attach part of the unallocated {unallocated} to the order that actually cost it. The allocation cannot exceed what is left.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <label htmlFor="deduction-order" className="text-xs font-medium">
                Order
              </label>
              <select id="deduction-order" value={orderId} onChange={(event) => setOrderId(event.target.value)} className="h-9 w-full rounded-md border bg-transparent px-2 text-sm">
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
                className="h-9 w-full rounded-md border bg-transparent px-2 text-right text-sm tabular-nums"
                placeholder="0.00"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="deduction-reason" className="text-xs font-medium">
                Reason <span className="text-destructive">*</span>
              </label>
              <Textarea id="deduction-reason" rows={2} value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button onClick={submit} loading={pending} disabled={pending || !amount || reason.trim().length < 5}>
              Allocate
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
