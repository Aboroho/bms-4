'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Check, Plus, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { PageHeader } from '@/components/shared/page-header';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { addInStorePaymentOrdersAction, removeInStorePaymentOrdersAction } from '@/features/in-store-payments/server/actions';
import { formatDate, formatDateTime } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { generateIdempotencyKey } from '@/lib/utils';

type EligibleOrder = { id: string; code: string; orderDate: string; customerName: string; collectedAmount: string; profitLossAmount: string };
type PaymentDetails = {
  id: string;
  reference: string;
  totalCollected: string;
  profitLossAmount: string;
  accountingStatus: 'NOT_ACCOUNTED' | 'ACCOUNTED';
  accountingBatch: { id: string; reference: string; accountingPeriod: string; accountingStatus: 'NOT_ACCOUNTED' | 'ACCOUNTED' } | null;
  createdByName: string | null;
  createdAt: string;
  orderCount: number;
  associations: Array<{
    id: string;
    orderId: string;
    amount: string;
    order: { id: string; code: string; date: string; customerName: string; totalCollected: string; profitLossAmount: string };
  }>;
};

export function InStorePaymentDetailWorkspace({
  payment,
  eligibleOrders,
  canManage,
}: {
  payment: PaymentDetails;
  eligibleOrders: EligibleOrder[];
  canManage: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [addOpen, setAddOpen] = React.useState(false);
  const [search, setSearch] = React.useState('');
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [removeTarget, setRemoveTarget] = React.useState<PaymentDetails['associations'][number] | null>(null);
  const idempotencyKey = React.useRef(generateIdempotencyKey());
  const locked = payment.accountingStatus === 'ACCOUNTED';
  const available = eligibleOrders.filter((order) => {
    const needle = search.trim().toLowerCase();
    return !needle || `${order.code} ${order.customerName}`.toLowerCase().includes(needle);
  });
  const selectedOrders = eligibleOrders.filter((order) => selected.has(order.id));
  const selectedCollected = selectedOrders.reduce((sum, order) => sum + Number(order.collectedAmount), 0);
  const selectedProfit = selectedOrders.reduce((sum, order) => sum + Number(order.profitLossAmount), 0);

  const openAdd = () => {
    setSearch('');
    setSelected(new Set());
    idempotencyKey.current = generateIdempotencyKey();
    setAddOpen(true);
  };
  const toggle = (id: string) => setSelected((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  const addOrders = () => {
    if (selected.size === 0) return;
    startTransition(async () => {
      const result = await addInStorePaymentOrdersAction({ paymentId: payment.id, orderIds: [...selected], idempotencyKey: idempotencyKey.current });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(`${result.data.orderIds.length} order${result.data.orderIds.length === 1 ? '' : 's'} added.`);
      setAddOpen(false);
      router.refresh();
    });
  };

  const removeOrder = (reason: string) => {
    if (!removeTarget) return;
    startTransition(async () => {
      const result = await removeInStorePaymentOrdersAction({ paymentId: payment.id, orderIds: [removeTarget.orderId], reason, confirmed: true });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(`Order ${removeTarget.order.code} removed from this payment.`);
      setRemoveTarget(null);
      router.refresh();
    });
  };

  return (
    <>
      <PageHeader
        title={<span className="font-mono">{payment.reference}</span>}
        description={`Created ${formatDateTime(payment.createdAt)}${payment.createdByName ? ` by ${payment.createdByName}` : ''}.`}
        breadcrumbs={[{ label: 'In-Store Payments', href: '/in-store-payments' }, { label: payment.reference }]}
        badge={<StatusBadge status={payment.accountingStatus} label={locked ? 'Accounted' : 'Not Accounted'} />}
        actions={canManage && !locked ? (
          <Button onClick={openAdd} disabled={eligibleOrders.length === 0}><Plus className="size-4" /> Add orders</Button>
        ) : undefined}
      />

      {payment.accountingBatch ? (
        <div className="rounded-xl border bg-muted/20 p-4 text-sm">
          Included in <Link href={`/accounting-batches/${payment.accountingBatch.id}`} className="font-mono font-semibold underline-offset-2 hover:underline">{payment.accountingBatch.reference}</Link>
          <span className="ml-2 text-muted-foreground">· Period {payment.accountingBatch.accountingPeriod} · {payment.accountingBatch.accountingStatus === 'ACCOUNTED' ? 'Finalized' : 'Not Accounted'}</span>
        </div>
      ) : null}

      <section className="grid gap-3 sm:grid-cols-3">
        <Summary label="Orders" value={String(payment.associations.length)} />
        <Summary label="Total collected" value={formatMoney(payment.totalCollected)} />
        <Summary label="Payment P/L" value={formatMoney(payment.profitLossAmount)} accent />
      </section>

      <section className="overflow-hidden rounded-xl border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-4">
          <div><h2 className="font-semibold">Associated in-store orders</h2><p className="text-xs text-muted-foreground">P/L is the sum of the linked orders’ shared P/L snapshots.</p></div>
          {canManage && !locked && payment.associations.length > 0 ? <p className="text-xs text-muted-foreground">Association changes are audited and refresh this payment summary.</p> : null}
        </div>
        {payment.associations.length === 0 ? (
          <div className="px-4 py-12 text-center text-sm text-muted-foreground">No active orders are linked to this payment.</div>
        ) : (
          <>
            <div className="hidden grid-cols-[1fr_1.3fr_1fr_1fr_auto] gap-3 border-b bg-muted/40 px-4 py-3 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground md:grid">
              <span>Order</span><span>Customer</span><span>Collected</span><span>Order P/L</span><span />
            </div>
            {payment.associations.map((association) => (
              <div key={association.id} className="flex flex-col gap-3 border-b px-4 py-4 last:border-b-0 md:grid md:grid-cols-[1fr_1.3fr_1fr_1fr_auto] md:items-center">
                <div><Link href={`/orders/${association.order.id}`} className="font-mono font-semibold underline-offset-2 hover:underline">{association.order.code}</Link><p className="text-xs text-muted-foreground">{formatDate(association.order.date)}</p></div>
                <p className="truncate text-sm text-muted-foreground">{association.order.customerName}</p>
                <div className="flex justify-between text-sm md:block"><span className="text-muted-foreground md:hidden">Collected</span><span className="tabular-nums">{formatMoney(association.order.totalCollected)}</span></div>
                <div className="flex justify-between text-sm md:block"><span className="text-muted-foreground md:hidden">Order P/L</span><span className="font-medium tabular-nums">{formatMoney(association.order.profitLossAmount)}</span></div>
                {canManage && !locked ? <Button size="sm" variant="destructive-outline" className="justify-self-end" onClick={() => setRemoveTarget(association)}><Trash2 className="size-3.5" /> Remove</Button> : <span className="text-xs text-muted-foreground">{locked ? 'Locked' : '—'}</span>}
              </div>
            ))}
          </>
        )}
      </section>

      <ResponsiveDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        title="Add in-store orders"
        description="Only unassociated, non-cancelled in-store orders can be selected."
        mobileDefaultHeight={0.86}
        maxWidth="max-w-3xl"
        contentClassName="space-y-4"
        footer={(
          <>
            <div className="mr-auto hidden text-xs text-muted-foreground sm:block">{selected.size} selected · {formatMoney(selectedCollected)} collected · {formatMoney(selectedProfit)} P/L</div>
            <Button type="button" variant="outline" onClick={() => setAddOpen(false)} disabled={pending}>Cancel</Button>
            <Button type="button" onClick={addOrders} disabled={selected.size === 0} loading={pending}><Check className="size-4" /> Add selected ({selected.size})</Button>
          </>
        )}
      >
        <div className="space-y-3">
          <div className="space-y-1.5"><Label htmlFor="add-order-search">Find an eligible order</Label><Input id="add-order-search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Order code or customer" /></div>
          {eligibleOrders.length === 0 ? <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">No eligible orders are currently available.</div> : available.length === 0 ? <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">No results for that search.</div> : (
            <div className="max-h-[48vh] space-y-2 overflow-y-auto pr-1">
              {available.map((order) => {
                const checked = selected.has(order.id);
                return <button key={order.id} type="button" aria-pressed={checked} onClick={() => toggle(order.id)} className={`grid w-full grid-cols-[auto_1fr_auto] items-center gap-3 rounded-xl border p-3 text-left transition ${checked ? 'border-primary/50 bg-primary/5' : 'hover:bg-muted/40'}`}>
                  <span className={`flex size-5 items-center justify-center rounded-md border ${checked ? 'border-primary bg-primary text-primary-foreground' : 'border-input'}`}>{checked ? <Check className="size-3.5" /> : null}</span>
                  <span className="min-w-0"><span className="flex flex-wrap items-center gap-2"><span className="font-mono text-sm font-semibold">{order.code}</span><span className="text-xs text-muted-foreground">{formatDate(order.orderDate)}</span></span><span className="block truncate text-xs text-muted-foreground">{order.customerName}</span></span>
                  <span className="text-right text-xs tabular-nums"><span className="block font-medium">{formatMoney(order.collectedAmount)}</span><span className="text-muted-foreground">P/L {formatMoney(order.profitLossAmount)}</span></span>
                </button>;
              })}
            </div>
          )}
          <div className="rounded-lg bg-muted/40 p-3 text-sm sm:hidden">{selected.size} selected · {formatMoney(selectedCollected)} collected · {formatMoney(selectedProfit)} P/L</div>
        </div>
      </ResponsiveDialog>

      <ConfirmDialog
        open={Boolean(removeTarget)}
        onOpenChange={(open) => { if (!open) setRemoveTarget(null); }}
        title="Remove this order from the payment?"
        description={removeTarget ? `Order ${removeTarget.order.code} will be unlinked. The order will be available to another unaccounted payment. Provide a reason for the audit record.` : undefined}
        confirmLabel="Remove order"
        requireReason
        reasonLabel="Removal reason"
        reasonPlaceholder="Explain why this order is being removed"
        loading={pending}
        onConfirm={removeOrder}
      />
    </>
  );
}

function Summary({ label, value, accent = false }: { label: string; value: string; accent?: boolean }) {
  return <div className="rounded-xl border bg-card p-4"><p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p><p className={`mt-1 text-lg font-semibold tabular-nums ${accent ? 'text-primary' : ''}`}>{value}</p></div>;
}
