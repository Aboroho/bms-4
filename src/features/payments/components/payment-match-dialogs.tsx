'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Check, Link2, Loader2, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { addOrderToPaymentAction, allocateDeductionAction, searchOrdersForPaymentAction } from '@/features/payments/actions';
import { formatMoney } from '@/lib/money';

type Candidate = {
  id: string;
  code: string;
  customerName: string;
  customerPhone: string | null;
  customerCollectable: string;
  amountPaid: string;
  matchedAmount: string;
  openAmount: string;
  courierStatus: string;
  settlementStatus: string;
  consignmentId: string | null;
  activePaymentId: string | null;
  activePaymentRef: string | null;
  activeAssociationId: string | null;
};

/** Adds an eligible, currently unlinked order with manually entered payment figures. */
export function MatchOrderDialog({
  paymentId,
  unmatchedReference,
  unmatchedConsignmentId,
  trigger,
}: {
  paymentId: string;
  unmatchedReference?: string | null;
  unmatchedConsignmentId?: string | null;
  trigger?: React.ReactNode;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [q, setQ] = React.useState('');
  const [includeAssociated, setIncludeAssociated] = React.useState(false);
  const [results, setResults] = React.useState<Candidate[]>([]);
  const [searching, setSearching] = React.useState(false);
  const [selected, setSelected] = React.useState<Candidate | null>(null);
  const [collectedAmount, setCollectedAmount] = React.useState('');
  const [deliveryCharge, setDeliveryCharge] = React.useState('');
  const [codCharge, setCodCharge] = React.useState('');
  const [otherCharge, setOtherCharge] = React.useState('');
  const [returnCharge, setReturnCharge] = React.useState('');
  const [pending, setPending] = React.useState(false);

  const search = React.useCallback(async (text: string, withAssociated: boolean) => {
    setSearching(true);
    const response = await searchOrdersForPaymentAction({ q: text, includeAssociated: withAssociated });
    setSearching(false);
    if (response.ok) setResults(response.data.orders);
    else toast.error(response.error);
  }, []);

  React.useEffect(() => {
    if (open) void search(q, includeAssociated);
  }, [open, q, includeAssociated, search]);

  const reset = () => {
    setSelected(null);
    setCollectedAmount('');
    setDeliveryCharge('');
    setCodCharge('');
    setOtherCharge('');
    setReturnCharge('');
    setQ('');
    setIncludeAssociated(false);
  };

  const addOrder = async (reason: string) => {
    if (!selected) return;
    setPending(true);
    const response = await addOrderToPaymentAction({
      paymentId,
      orderId: selected.id,
      unmatchedReference: unmatchedReference ?? null,
      collectedAmount,
      deliveryCharge: deliveryCharge || null,
      codCharge: codCharge || null,
      otherCharge: otherCharge || null,
      returnCharge: returnCharge || null,
      reason,
      confirmed: true,
      replaceAssociation: selected.activeAssociationId !== null,
      expectedCurrentAssociationId: selected.activeAssociationId ?? undefined,
    });
    setPending(false);
    if (!response.ok) {
      toast.error(response.error);
      return;
    }
    toast.success(selected.activePaymentRef
      ? `${selected.code} was moved from ${selected.activePaymentRef} to this payment.`
      : `${selected.code} added to this courier payment as a manual match.`);
    setConfirmOpen(false);
    setOpen(false);
    reset();
    router.refresh();
  };

  const close = (next: boolean) => {
    setOpen(next);
    if (!next) reset();
  };
  const validMoneyInput = (value: string) => !value.trim() || /^\d+(\.\d{1,2})?$/.test(value.trim());
  const canReview = Boolean(
    selected &&
      collectedAmount.trim() &&
      (!unmatchedConsignmentId || selected.consignmentId === unmatchedConsignmentId) &&
      [collectedAmount, deliveryCharge, codCharge, otherCharge, returnCharge].every(validMoneyInput) &&
      !pending,
  );

  return (
    <>
      <span onClick={() => { setQ(unmatchedConsignmentId ?? ''); setOpen(true); }} className="contents">
        {trigger ?? (
          <Button size="sm" variant="outline">
            <Link2 className="size-3.5" /> Add order manually
          </Button>
        )}
      </span>

      <ResponsiveDialog mobileDefaultHeight={0.78}
        open={open}
        onOpenChange={close}
        title={unmatchedReference ? 'Manually match courier reference' : 'Add order manually'}
        description={
          unmatchedReference
            ? `Assign reference ${unmatchedReference} only to the system order with consignment ID ${unmatchedConsignmentId ?? 'reported by the courier'}. The server rechecks the current courier detail before saving.`
            : 'Search unlinked courier orders. Any non-store order with a consignment ID is eligible regardless of delivery stage; delivered/returned orders without an ID remain eligible. Turn on the replacement toggle to see existing associations.'
        }
        maxWidth="sm:max-w-xl"
        contentClassName="space-y-3"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => close(false)} disabled={pending}>Cancel</Button>
            <Button
              type="button"
              onClick={() => setConfirmOpen(true)}
              disabled={!canReview}
            >
              Review and confirm
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="relative">
            <Search className="absolute left-2 top-2.5 size-4 text-muted-foreground" />
            <input
              value={q}
              onChange={(event) => setQ(event.target.value)}
              placeholder="Order number, phone or consignment ID"
              aria-label="Search eligible orders by order number, phone or consignment ID"
              className="h-10 w-full rounded-md border bg-transparent pl-8 pr-2 text-sm"
            />
          </div>
          <Button
            type="button"
            size="sm"
            variant={includeAssociated ? 'secondary' : 'outline'}
            aria-pressed={includeAssociated}
            onClick={() => setIncludeAssociated((current) => !current)}
          >
            {includeAssociated ? 'Hide already matched orders' : 'Show already matched orders'}
          </Button>
          <div className="max-h-48 space-y-1 overflow-y-auto overscroll-contain rounded-md border p-1">
            {searching ? (
              <p className="flex items-center gap-2 p-2 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" /> Searching…</p>
            ) : results.length === 0 ? (
              <p className="p-2 text-xs text-muted-foreground">
                {includeAssociated ? 'No eligible orders match that search.' : 'No eligible unlinked orders match that search.'}
              </p>
            ) : (
              results.map((order) => (
                <button
                  key={order.id}
                  type="button"
                  onClick={() => setSelected(order)}
                  aria-pressed={selected?.id === order.id}
                  className={`flex min-h-11 w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent ${selected?.id === order.id ? 'bg-accent' : ''}`}
                >
                  <span className="min-w-0">
                    <span className="block font-mono font-medium">{order.code}</span>
                    <span className="block break-words text-muted-foreground">
                      {order.customerName} · {order.courierStatus.toLowerCase().replaceAll('_', ' ')}
                      {order.activePaymentRef ? ` · already linked to ${order.activePaymentRef}` : ''}
                    </span>
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="text-right tabular-nums">
                      <span className="block">{formatMoney(order.openAmount)} due</span>
                      {order.consignmentId ? <span className="block font-mono text-[10px] text-muted-foreground">{order.consignmentId}</span> : null}
                    </span>
                    {selected?.id === order.id ? <Check className="size-3.5" /> : null}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>

        {selected ? (
          <div className="space-y-3 rounded-md border p-3">
            <div className="flex flex-wrap justify-between gap-2 text-xs">
              <span><strong>{selected.code}</strong> · collectable {formatMoney(selected.customerCollectable)}</span>
              <span className="text-muted-foreground">Advance {formatMoney(selected.amountPaid)} · remaining due {formatMoney(selected.openAmount)}</span>
            </div>
            {selected.activePaymentRef ? (
              <p className="rounded-md border border-warning/40 bg-warning/10 p-2 text-xs text-warning">
                This order is currently linked to payment {selected.activePaymentRef}. Confirming will deactivate that link and keep it in the association history.
              </p>
            ) : null}
            <p className="text-xs text-muted-foreground">These figures come from the courier, not the order form. Courier delivery charge is stored separately and does not change the delivery charge billed to the customer. Blank courier charge fields stay unknown.</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="manual-collected-amount">Amount collected by courier *</Label>
                <Input id="manual-collected-amount" inputMode="decimal" value={collectedAmount} onChange={(event) => setCollectedAmount(event.target.value)} placeholder="0.00" />
              </div>
              {[
                ['manual-delivery-charge', 'Courier delivery charge', deliveryCharge, setDeliveryCharge],
                ['manual-cod-charge', 'Courier COD charge', codCharge, setCodCharge],
                ['manual-other-charge', 'Other courier charge', otherCharge, setOtherCharge],
                ['manual-return-charge', 'Courier return charge', returnCharge, setReturnCharge],
              ].map(([id, label, value, setter]) => (
                <div key={String(id)} className="space-y-1.5">
                  <Label htmlFor={String(id)}>{String(label)}</Label>
                  <Input id={String(id)} inputMode="decimal" value={String(value)} onChange={(event) => (setter as (next: string) => void)(event.target.value)} placeholder="Not reported" />
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </ResponsiveDialog>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={selected?.activePaymentRef ? 'Confirm replacement of payment association' : 'Confirm manual order match'}
        description={
          selected?.activePaymentRef
            ? `This will replace the order's current association with payment ${selected.activePaymentRef}. The old association remains in history.`
            : 'This will associate the selected order with this courier payment and write its collected amount and courier charges to separate courier fields on the order. The customer delivery charge will not change.'
        }
        effects={
          <ul className="space-y-1 text-xs">
            <li>Order: {selected?.code ?? '—'}</li>
            {selected?.activePaymentRef ? <li>Existing payment association: {selected.activePaymentRef} (will be deactivated)</li> : null}
            <li>Courier collected: {collectedAmount ? formatMoney(collectedAmount) : '—'}</li>
            <li>Courier charges: delivery {deliveryCharge ? formatMoney(deliveryCharge) : '—'}, COD {codCharge ? formatMoney(codCharge) : '—'}, other {otherCharge ? formatMoney(otherCharge) : '—'}, return {returnCharge ? formatMoney(returnCharge) : '—'}</li>
            <li>This order will be linked to one payment only; its match provenance will be recorded as Manual.</li>
          </ul>
        }
        confirmLabel="Confirm and add order"
        tone="destructive"
        requireReason
        reasonLabel="Reason for manual match"
        reasonPlaceholder="Cite the statement line or reconciliation reason (5+ characters)"
        loading={pending}
        onConfirm={(reason) => void addOrder(reason)}
      />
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
