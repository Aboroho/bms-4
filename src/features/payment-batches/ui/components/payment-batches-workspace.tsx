'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Check, CreditCard, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { StatusBadge } from '@/components/shared/status-badge';
import {
  createPaymentBatchAction,
  listPaymentBatchCandidatesAction,
} from '@/features/payment-batches/server/actions';
import { formatDate, formatDateTime } from '@/lib/dates';
import { formatMoney, sum } from '@/lib/money';
import { generateIdempotencyKey } from '@/lib/utils';

type StoreOption = { id: string; name: string; code: string };

export type PaymentBatchRow = {
  id: string;
  reference: string;
  title: string | null;
  storeId: string;
  store: { name: string } | null;
  totalCollected: string;
  totalCharges: string;
  totalRefunds: string;
  totalProductCost: string;
  profitLossAmount: string;
  isResolved: boolean;
  staleOrderCount: number;
  lastSyncedAt: string | null;
  lastSyncedByName: string | null;
  createdByName: string | null;
  createdAt: string;
  accountingBatchId: string | null;
  accountingBatch: { id: string; reference: string; accountingPeriod: string; accountingStatus: 'NOT_ACCOUNTED' | 'ACCOUNTED' } | null;
  orderCount: number;
};

export type PaymentBatchOrderCandidate = {
  id: string;
  code: string;
  orderDate: string;
  customerName: string | null;
  channel: string;
  status: string;
  eligible: boolean;
  reasons: string[];
  totalCollected: string;
  totalCharges: string;
  netReceived: string;
  totalRefunds: string;
  productCost: string;
  profitLoss: string;
  resolved: boolean;
  courier: {
    courierCod: string | null;
    courierCollected: string;
    courierDeliveryCharge: string;
    courierCodCharge: string;
    receivedFromCourier: string;
  };
};

export function PaymentBatchesWorkspace({
  batches,
  stores,
  canCreate,
}: {
  batches: PaymentBatchRow[];
  stores: StoreOption[];
  canCreate: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [open, setOpen] = React.useState(false);
  const [storeId, setStoreId] = React.useState(stores[0]?.id ?? '');
  const [title, setTitle] = React.useState('');
  const [query, setQuery] = React.useState('');
  const [candidates, setCandidates] = React.useState<PaymentBatchOrderCandidate[]>([]);
  const [loadingCandidates, setLoadingCandidates] = React.useState(false);
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const idempotencyKey = React.useRef(generateIdempotencyKey());

  const eligible = candidates.filter((order) => order.eligible);
  const selectedOrders = candidates.filter((order) => selected.has(order.id));
  const selectedProfit = sum(selectedOrders.map((order) => order.profitLoss));
  const selectedCollected = sum(selectedOrders.map((order) => order.totalCollected));

  const loadCandidates = React.useCallback((nextStoreId: string) => {
    if (!nextStoreId) return;
    setLoadingCandidates(true);
    setSelected(new Set());
    void listPaymentBatchCandidatesAction({ storeId: nextStoreId }).then((result) => {
      setLoadingCandidates(false);
      if (!result.ok) {
        setCandidates([]);
        toast.error(result.error);
        return;
      }
      setCandidates(result.data);
    });
  }, []);

  const openCreate = () => {
    const firstStore = stores[0]?.id ?? '';
    setTitle('');
    setQuery('');
    setStoreId(firstStore);
    idempotencyKey.current = generateIdempotencyKey();
    setOpen(true);
    loadCandidates(firstStore);
  };

  const toggle = (id: string, checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const selectAll = () => setSelected(new Set(eligible.map((order) => order.id)));
  const clearAll = () => setSelected(new Set());

  const submit = () => {
    if (selected.size === 0 || !storeId || pending) return;
    startTransition(async () => {
      const result = await createPaymentBatchAction({
        storeId,
        title: title.trim() || null,
        orderIds: [...selected],
        idempotencyKey: idempotencyKey.current,
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(`Payment batch ${result.data.reference} created with ${result.data.orderCount} orders.`);
      setOpen(false);
      router.push(`/payment-batches/${result.data.id}`);
      router.refresh();
    });
  };

  const visible = candidates.filter((order) =>
    `${order.code} ${order.customerName ?? ''} ${order.status}`.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium">{batches.length} {batches.length === 1 ? 'batch' : 'batches'}</p>
          <p className="text-xs text-muted-foreground">Each order is snapshotted once and belongs to one batch. Re-syncing refreshes only the orders already inside a batch.</p>
        </div>
        {canCreate ? <Button onClick={openCreate} disabled={stores.length === 0}><Plus className="size-4" /> Create batch</Button> : null}
      </div>

      {batches.length === 0 ? (
        <div className="rounded-2xl border border-dashed bg-card px-6 py-14 text-center">
          <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-xl bg-muted text-muted-foreground"><CreditCard className="size-5" /></div>
          <p className="font-semibold">No payment batches yet</p>
          <p className="mt-1 text-sm text-muted-foreground">Group settled orders of one store into a batch, then include the batch in an accounting period.</p>
          {canCreate ? <Button className="mt-4" onClick={openCreate} disabled={stores.length === 0}><Plus className="size-4" /> Create first batch</Button> : null}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <div className="hidden grid-cols-[1fr_1.1fr_0.8fr_0.6fr_0.9fr_1fr_1.1fr_auto] gap-3 border-b bg-muted/40 px-4 py-3 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground lg:grid">
            <span>Reference</span><span>Store</span><span>Orders</span><span>Collected</span><span>P/L</span><span>Accounting</span><span>Snapshot</span><span />
          </div>
          {batches.map((batch) => (
            <Link key={batch.id} href={`/payment-batches/${batch.id}`} className="group flex flex-col gap-3 border-b px-4 py-4 transition hover:bg-muted/30 last:border-b-0 lg:grid lg:grid-cols-[1fr_1.1fr_0.8fr_0.6fr_0.9fr_1fr_1.1fr_auto] lg:items-center">
              <div>
                <p className="font-mono font-semibold group-hover:underline">{batch.reference}</p>
                <p className="truncate text-xs text-muted-foreground">{batch.title ?? 'Untitled batch'} · {formatDateTime(batch.createdAt)}</p>
              </div>
              <div className="flex justify-between text-sm lg:block"><span className="text-muted-foreground lg:hidden">Store</span><span className="truncate">{batch.store?.name ?? '—'}</span></div>
              <div className="flex justify-between text-sm lg:block"><span className="text-muted-foreground lg:hidden">Orders</span><span className="tabular-nums">{batch.orderCount}</span></div>
              <div className="flex justify-between text-sm lg:block"><span className="text-muted-foreground lg:hidden">Collected</span><span className="tabular-nums">{formatMoney(batch.totalCollected)}</span></div>
              <div className="flex justify-between text-sm lg:block">
                <span className="text-muted-foreground lg:hidden">P/L</span>
                {batch.isResolved ? <span className="font-semibold tabular-nums">{formatMoney(batch.profitLossAmount)}</span> : <span className="text-xs text-warning">Unresolved</span>}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {batch.accountingBatch ? (
                  <>
                    <StatusBadge status={batch.accountingBatch.accountingStatus} label={batch.accountingBatch.accountingStatus === 'ACCOUNTED' ? 'Accounted' : 'In batch'} />
                    <span className="font-mono text-muted-foreground">{batch.accountingBatch.reference}</span>
                  </>
                ) : <span className="text-muted-foreground">Not in a batch</span>}
              </div>
              <div className="text-xs text-muted-foreground">
                {batch.lastSyncedAt ? `Synced ${formatDate(batch.lastSyncedAt)}${batch.lastSyncedByName ? ` · ${batch.lastSyncedByName}` : ''}` : 'Never re-synced'}
                {batch.staleOrderCount > 0 ? <span className="mt-1 block text-warning">{batch.staleOrderCount} stale order snapshot(s)</span> : null}
              </div>
              <span className="hidden justify-end text-muted-foreground lg:flex">›</span>
            </Link>
          ))}
        </div>
      )}

      <ResponsiveDialog
        open={open}
        onOpenChange={setOpen}
        title="Create payment batch"
        description="Select settled orders from one store. Eligibility is re-validated on the server inside the transaction."
        mobileDefaultHeight={0.92}
        maxWidth="max-w-4xl"
        contentClassName="space-y-4"
        footer={(
          <>
            <div className="mr-auto hidden text-xs text-muted-foreground sm:block">
              {selected.size} selected · collected {formatMoney(selectedCollected)} · P/L {formatMoney(selectedProfit)}
            </div>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>Cancel</Button>
            <Button type="button" onClick={submit} loading={pending} disabled={selected.size === 0}><Check className="size-4" /> Create batch ({selected.size})</Button>
          </>
        )}
      >
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="payment-batch-store">Store</Label>
              <Select value={storeId} onValueChange={(value) => { setStoreId(value); loadCandidates(value); }}>
                <SelectTrigger id="payment-batch-store" className="w-full"><SelectValue placeholder="Choose a store" /></SelectTrigger>
                <SelectContent>
                  {stores.map((store) => <SelectItem key={store.id} value={store.id}>{store.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="payment-batch-title">Title <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <Input id="payment-batch-title" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={160} placeholder="e.g. Pathao settlement week 51" />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex-1">
              <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search by order code, customer, or status" aria-label="Search candidate orders" />
            </div>
            <Button type="button" variant="outline" size="sm" onClick={selectAll} disabled={eligible.length === 0 || loadingCandidates}>Select eligible ({eligible.length})</Button>
            <Button type="button" variant="outline" size="sm" onClick={clearAll} disabled={selected.size === 0}>Clear</Button>
          </div>
          {loadingCandidates ? (
            <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">Loading orders…</p>
          ) : visible.length === 0 ? (
            <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">No orders are available for this store.</p>
          ) : (
            <div className="max-h-[45vh] space-y-2 overflow-y-auto pr-1">
              {visible.map((order) => (
                <label
                  key={order.id}
                  aria-disabled={!order.eligible}
                  className={`grid grid-cols-[auto_1fr] gap-3 rounded-xl border p-3 transition sm:grid-cols-[auto_1fr_auto] sm:items-center ${order.eligible ? 'cursor-pointer hover:bg-muted/30 has-[:checked]:border-primary/50 has-[:checked]:bg-primary/5' : 'cursor-not-allowed opacity-60'}`}
                >
                  <Checkbox
                    checked={selected.has(order.id)}
                    disabled={!order.eligible}
                    onCheckedChange={(checked) => { if (order.eligible) toggle(order.id, checked === true); }}
                    aria-label={`Select order ${order.code}`}
                  />
                  <div className="min-w-0">
                    <p className="font-mono text-sm font-semibold">{order.code} <span className="ml-1 font-sans text-xs font-normal text-muted-foreground">{order.status.replaceAll('_', ' ').toLowerCase()}</span></p>
                    <p className="truncate text-xs text-muted-foreground">{order.customerName ?? 'No customer'} · {formatDate(order.orderDate)}</p>
                    {order.eligible ? null : <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-warning">{order.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>}
                  </div>
                  <div className="text-right text-xs tabular-nums">
                    <p className="font-semibold">{order.resolved ? `${formatMoney(order.profitLoss)} P/L` : 'Unresolved P/L'}</p>
                    <p className="text-muted-foreground">Collected {formatMoney(order.totalCollected)} · charges {formatMoney(order.totalCharges)}</p>
                    <p className="text-muted-foreground">Courier collected {formatMoney(order.courier.courierCollected)} · received {formatMoney(order.courier.receivedFromCourier)}</p>
                  </div>
                </label>
              ))}
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            Select-all only picks eligible orders. An order qualifies when every line is delivered, exchanged, in exchange/return processing, returned or cancelled, every cost snapshot is present, the profit/loss resolves, and the order is not already in a batch.
          </p>
        </div>
      </ResponsiveDialog>
    </>
  );
}
