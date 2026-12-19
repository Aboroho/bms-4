'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ArrowUpRight, Check, Plus, Store } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { StatusBadge } from '@/components/shared/status-badge';
import { createInStorePaymentAction } from '@/features/in-store-payments/server/actions';
import { formatDate, formatDateTime } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { generateIdempotencyKey } from '@/lib/utils';

type EligibleOrder = {
  id: string;
  code: string;
  orderDate: string;
  customerName: string;
  collectedAmount: string;
  profitLossAmount: string;
};

type PaymentRow = {
  id: string;
  reference: string;
  totalCollected: string;
  profitLossAmount: string;
  accountingStatus: 'NOT_ACCOUNTED' | 'ACCOUNTED';
  accountingBatch: { id: string; reference: string; accountingPeriod: string; accountingStatus: 'NOT_ACCOUNTED' | 'ACCOUNTED' } | null;
  createdAt: string;
  createdByName: string | null;
  orderCount: number;
};

export function InStorePaymentsWorkspace({
  payments,
  eligibleOrders,
  canCreate,
}: {
  payments: PaymentRow[];
  eligibleOrders: EligibleOrder[];
  canCreate: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const idempotencyKey = React.useRef(generateIdempotencyKey());
  const shownOrders = eligibleOrders.filter((order) => {
    const needle = query.trim().toLowerCase();
    return !needle || `${order.code} ${order.customerName}`.toLowerCase().includes(needle);
  });
  const selectedOrders = eligibleOrders.filter((order) => selected.has(order.id));
  const selectedCollected = selectedOrders.reduce((sum, order) => sum + Number(order.collectedAmount), 0);
  const selectedProfit = selectedOrders.reduce((sum, order) => sum + Number(order.profitLossAmount), 0);

  const openCreate = () => {
    setQuery('');
    setSelected(new Set());
    idempotencyKey.current = generateIdempotencyKey();
    setOpen(true);
  };

  const toggle = (id: string) => setSelected((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  const submit = () => {
    if (selected.size === 0 || pending) return;
    startTransition(async () => {
      const result = await createInStorePaymentAction({ orderIds: [...selected], idempotencyKey: idempotencyKey.current });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(`In-store payment ${result.data.reference} created.`);
      setOpen(false);
      router.push(`/in-store-payments/${result.data.id}`);
      router.refresh();
    });
  };

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium">{payments.length} {payments.length === 1 ? 'payment' : 'payments'}</p>
          <p className="text-xs text-muted-foreground">Payment P/L is recalculated from linked orders until the record is accounted.</p>
        </div>
        {canCreate ? <Button onClick={openCreate}><Plus className="size-4" /> Create in-store payment</Button> : null}
      </div>

      {payments.length === 0 ? (
        <div className="rounded-2xl border border-dashed bg-card px-6 py-14 text-center">
          <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-xl bg-muted text-muted-foreground"><Store className="size-5" /></div>
          <p className="font-semibold">No in-store payment records yet</p>
          <p className="mt-1 text-sm text-muted-foreground">Select eligible in-store orders to create the first payment record.</p>
          {canCreate ? <Button className="mt-4" onClick={openCreate} disabled={eligibleOrders.length === 0}><Plus className="size-4" /> Create payment</Button> : null}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <div className="hidden grid-cols-[1.1fr_1fr_1fr_0.75fr_1.2fr_auto] gap-3 border-b bg-muted/40 px-4 py-3 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground md:grid">
            <span>Reference</span><span>Total collected</span><span>Profit / loss</span><span>Orders</span><span>Accounting</span><span />
          </div>
          {payments.map((payment) => (
            <Link key={payment.id} href={`/in-store-payments/${payment.id}`} className="group flex flex-col gap-3 border-b px-4 py-4 transition hover:bg-muted/30 last:border-b-0 md:grid md:grid-cols-[1.1fr_1fr_1fr_0.75fr_1.2fr_auto] md:items-center">
              <div>
                <p className="font-mono font-semibold group-hover:underline">{payment.reference}</p>
                <p className="text-xs text-muted-foreground">{formatDateTime(payment.createdAt)}{payment.createdByName ? ` · ${payment.createdByName}` : ''}</p>
              </div>
              <div className="flex justify-between text-sm md:block"><span className="text-muted-foreground md:hidden">Collected</span><span className="font-medium tabular-nums">{formatMoney(payment.totalCollected)}</span></div>
              <div className="flex justify-between text-sm md:block"><span className="text-muted-foreground md:hidden">P/L</span><span className="font-medium tabular-nums">{formatMoney(payment.profitLossAmount)}</span></div>
              <div className="flex justify-between text-sm md:block"><span className="text-muted-foreground md:hidden">Orders</span><span>{payment.orderCount}</span></div>
              <div className="flex items-center justify-between gap-2 md:block">
                <StatusBadge status={payment.accountingStatus} label={payment.accountingStatus === 'ACCOUNTED' ? 'Accounted' : 'Not Accounted'} />
                {payment.accountingBatch ? <span className="ml-2 text-xs text-muted-foreground">{payment.accountingBatch.reference}</span> : null}
              </div>
              <span className="hidden justify-end text-muted-foreground md:flex"><ArrowUpRight className="size-4" /></span>
            </Link>
          ))}
        </div>
      )}

      <ResponsiveDialog
        open={open}
        onOpenChange={setOpen}
        title="Create in-store payment"
        description="Select existing, non-cancelled in-store orders. The system links the actual order records; an order can have only one active payment association."
        mobileDefaultHeight={0.86}
        maxWidth="max-w-3xl"
        contentClassName="space-y-4"
        footer={(
          <>
            <div className="mr-auto hidden text-xs text-muted-foreground sm:block">
              {selected.size} selected · collected {formatMoney(selectedCollected)} · P/L {formatMoney(selectedProfit)}
            </div>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>Cancel</Button>
            <Button type="button" onClick={submit} loading={pending} disabled={selected.size === 0}>
              <Check className="size-4" /> Create payment ({selected.size})
            </Button>
          </>
        )}
      >
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="eligible-order-search">Find an order</Label>
            <Input id="eligible-order-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Order code or customer" />
          </div>
          {eligibleOrders.length === 0 ? (
            <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">No eligible in-store orders are currently unassociated.</div>
          ) : shownOrders.length === 0 ? (
            <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">No orders match that search.</div>
          ) : (
            <div className="max-h-[48vh] space-y-2 overflow-y-auto pr-1">
              {shownOrders.map((order) => {
                const checked = selected.has(order.id);
                return (
                  <button
                    key={order.id}
                    type="button"
                    onClick={() => toggle(order.id)}
                    className={`grid w-full grid-cols-[auto_1fr_auto] items-center gap-3 rounded-xl border p-3 text-left transition ${checked ? 'border-primary/50 bg-primary/5' : 'hover:bg-muted/40'}`}
                    aria-pressed={checked}
                  >
                    <span className={`flex size-5 items-center justify-center rounded-md border ${checked ? 'border-primary bg-primary text-primary-foreground' : 'border-input'}`}>{checked ? <Check className="size-3.5" /> : null}</span>
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center gap-2"><span className="font-mono text-sm font-semibold">{order.code}</span><span className="text-xs text-muted-foreground">{formatDate(order.orderDate)}</span></span>
                      <span className="block truncate text-xs text-muted-foreground">{order.customerName}</span>
                    </span>
                    <span className="text-right text-xs tabular-nums">
                      <span className="block font-medium">{formatMoney(order.collectedAmount)}</span>
                      <span className="text-muted-foreground">P/L {formatMoney(order.profitLossAmount)}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          <div className="rounded-lg bg-muted/40 p-3 text-sm sm:hidden">
            <p>{selected.size} selected</p><p className="text-xs text-muted-foreground">Collected {formatMoney(selectedCollected)} · P/L {formatMoney(selectedProfit)}</p>
          </div>
          {eligibleOrders.length === 500 ? <p className="text-xs text-muted-foreground">Showing the 500 newest eligible orders. Search within this list and create a payment before selecting older orders.</p> : null}
        </div>
      </ResponsiveDialog>
    </>
  );
}
