'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ArrowLeft, LockKeyhole, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import {
  addPaymentBatchOrdersAction,
  deletePaymentBatchAction,
  listPaymentBatchCandidatesAction,
  removePaymentBatchOrderAction,
  renamePaymentBatchAction,
  resyncPaymentBatchAction,
} from '@/features/payment-batches/server/actions';
import type { PaymentBatchOrderCandidate } from '@/features/payment-batches/ui/components/payment-batches-workspace';
import { formatDateTime } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { can } from '@/lib/auth/authorize';

type CourierView = {
  codDue: string | null;
  collected: string;
  deliveryCharge: string;
  codCharge: string;
  otherCharge: string;
  returnCharge: string;
  received: string;
};

type OrderSnapshot = {
  id: string;
  orderId: string;
  orderCode: string;
  totalCollected: string;
  totalCharges: string;
  netReceived: string;
  totalRefunds: string;
  productCost: string;
  originalExchangedCost: string;
  profitLoss: string;
  resolved: boolean;
  snapshotAt: string;
  isStale: boolean;
  staleReason: string | null;
  breakdown: {
    courier: CourierView;
    collections: Array<{ amount: string; source: string; paymentMethod: string }>;
    charges: Array<{ amount: string; chargeType: string; source: string }>;
    refunds: Array<{ amount: string; code: string | null }>;
    lines: Array<{ id: string; status: string; quantity: number; unitCost: string | null; cost: string }>;
    exchange: Array<{ id: string; quantity: number; status: string; unitCost: string | null; cost: string | null }>;
    unresolvedReasons: string[];
  };
};

export type PaymentBatchDetail = {
  id: string;
  reference: string;
  title: string | null;
  storeId: string;
  storeName: string;
  totalCollected: string;
  totalCharges: string;
  totalRefunds: string;
  totalProductCost: string;
  totalOriginalExchangedCost: string;
  profitLossAmount: string;
  isResolved: boolean;
  staleOrderCount: number;
  lastSyncedAt: string | null;
  lastSyncedByName: string | null;
  createdByName: string | null;
  createdAt: string;
  accountingBatch: { id: string; reference: string; accountingPeriod: string; accountingStatus: 'NOT_ACCOUNTED' | 'ACCOUNTED' } | null;
  orderCount: number;
  locked: boolean;
  blockers: string[];
  orders: OrderSnapshot[];
};

/** The five courier metrics a batch row may show. Nothing else is derived here. */
const COURIER_COLUMNS = [
  { key: 'codDue', label: 'Courier COD' },
  { key: 'collected', label: 'Courier Collected' },
  { key: 'deliveryCharge', label: 'Courier Delivery Charge' },
  { key: 'codCharge', label: 'Courier COD Charge' },
  { key: 'received', label: 'Received From Courier' },
] as const;

export function PaymentBatchDetailWorkspace({
  batch,
  canManage,
}: {
  batch: PaymentBatchDetail;
  canManage: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [resyncOpen, setResyncOpen] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [renameOpen, setRenameOpen] = React.useState(false);
  const [removeTarget, setRemoveTarget] = React.useState<OrderSnapshot | null>(null);
  const [title, setTitle] = React.useState(batch.title ?? '');
  const [addOpen, setAddOpen] = React.useState(false);
  const [candidates, setCandidates] = React.useState<PaymentBatchOrderCandidate[]>([]);
  const [loadingCandidates, setLoadingCandidates] = React.useState(false);
  const [selectedOrders, setSelectedOrders] = React.useState<Set<string>>(new Set());
  const [orderQuery, setOrderQuery] = React.useState('');
  const editable = canManage && !batch.locked;

  const eligibleCandidates = candidates.filter((order) => order.eligible);
  const visibleCandidates = eligibleCandidates.filter((order) =>
    `${order.code} ${order.customerName ?? ''}`.toLowerCase().includes(orderQuery.trim().toLowerCase()),
  );
  const excludedCandidates = candidates.length - eligibleCandidates.length;

  const loadCandidates = React.useCallback(() => {
    setLoadingCandidates(true);
    setSelectedOrders(new Set());
    void listPaymentBatchCandidatesAction({ storeId: batch.storeId }).then((result) => {
      setLoadingCandidates(false);
      if (!result.ok) {
        setCandidates([]);
        toast.error(result.error);
        return;
      }
      setCandidates(result.data);
    });
  }, [batch.storeId]);

  const openAddOrders = () => {
    setOrderQuery('');
    setAddOpen(true);
    loadCandidates();
  };

  const toggleOrder = (orderId: string, checked: boolean) => {
    setSelectedOrders((current) => {
      const next = new Set(current);
      if (checked) next.add(orderId);
      else next.delete(orderId);
      return next;
    });
  };

  const addOrders = () => {
    if (selectedOrders.size === 0 || pending) return;
    startTransition(async () => {
      const result = await addPaymentBatchOrdersAction({ paymentBatchId: batch.id, orderIds: [...selectedOrders] });
      if (!result.ok) {
        toast.error(result.error);
        // The batch may have changed under this dialog: reload the candidates.
        loadCandidates();
        return;
      }
      toast.success(`${result.data.orderCodes.length} order(s) added to the batch.`);
      setAddOpen(false);
      setSelectedOrders(new Set());
      router.refresh();
    });
  };

  const resync = () => startTransition(async () => {
    const result = await resyncPaymentBatchAction({ paymentBatchId: batch.id, reason: null });
    if (!result.ok) { toast.error(result.error); return; }
    toast.success(`Re-synced ${result.data.orderCount} orders; ${result.data.staleBefore} stale snapshot(s) were refreshed.`);
    setResyncOpen(false);
    router.refresh();
  });

  const rename = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await renamePaymentBatchAction({ paymentBatchId: batch.id, title: title.trim() || null });
      if (!result.ok) { toast.error(result.error); return; }
      toast.success('Batch renamed.');
      setRenameOpen(false);
      router.refresh();
    });
  };

  const removeOrder = (reason: string) => {
    if (!removeTarget) return;
    startTransition(async () => {
      const result = await removePaymentBatchOrderAction({ paymentBatchId: batch.id, orderId: removeTarget.orderId, reason });
      if (!result.ok) { toast.error(result.error); return; }
      toast.success(`Order ${removeTarget.orderCode} removed from the batch.`);
      setRemoveTarget(null);
      router.refresh();
    });
  };

  const remove = () => startTransition(async () => {
    const result = await deletePaymentBatchAction({ paymentBatchId: batch.id, confirmed: true });
    if (!result.ok) { toast.error(result.error); return; }
    toast.success(`Payment batch ${result.data.reference} deleted.`);
    router.push('/payment-batches');
    router.refresh();
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title={<span className="font-mono">{batch.reference}</span>}
        description={`${batch.title ?? 'Untitled batch'} · ${batch.storeName} · ${batch.orderCount} orders · created ${formatDateTime(batch.createdAt)}${batch.createdByName ? ` by ${batch.createdByName}` : ''}.`}
        breadcrumbs={[{ label: 'Payment Batches', href: '/payment-batches' }, { label: batch.reference }]}
        badge={<StatusBadge status={batch.isResolved ? 'RESOLVED' : 'UNRESOLVED'} label={batch.isResolved ? 'Resolved' : 'Unresolved'} />}
        actions={(
          <>
            <Button asChild variant="outline"><Link href="/payment-batches"><ArrowLeft className="size-4" /> All batches</Link></Button>
            {editable ? <Button variant="outline" onClick={() => { setTitle(batch.title ?? ''); setRenameOpen(true); }}>Rename</Button> : null}
            {editable ? <Button onClick={openAddOrders}><Plus className="size-4" /> Add orders</Button> : null}
            {editable ? <Button variant="outline" onClick={() => setResyncOpen(true)}><RefreshCw className="size-4" /> Re-sync</Button> : null}
            {editable ? <Button variant="destructive-outline" onClick={() => setDeleteOpen(true)}><Trash2 className="size-4" /> Delete batch</Button> : null}
          </>
        )}
      />

      {batch.locked ? (
        <div className="flex items-start gap-3 rounded-xl border border-success/30 bg-success/5 p-4 text-sm">
          <LockKeyhole className="mt-0.5 size-4 shrink-0 text-success" />
          <div>
            <p className="font-semibold">Locked by a closed accounting batch.</p>
            <p className="mt-1 text-muted-foreground">
              {batch.accountingBatch ? <Link href={`/accounting-batches/${batch.accountingBatch.id}`} className="font-mono underline-offset-2 hover:underline">{batch.accountingBatch.reference}</Link> : 'Its accounting batch'} is accounted, so no order can be added to or removed from this batch and it cannot be re-synced, renamed or deleted. Reopen that accounting batch to make changes.
            </p>
          </div>
        </div>
      ) : null}

      {!batch.locked && batch.blockers.length > 0 ? (
        <div className="rounded-xl border border-warning/30 bg-warning/5 p-4 text-sm">
          <p className="font-semibold">This batch cannot be accounted yet</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-muted-foreground">{batch.blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}</ul>
        </div>
      ) : null}

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Summary label="Collected" value={formatMoney(batch.totalCollected)} />
        <Summary label="Charges" value={`− ${formatMoney(batch.totalCharges)}`} />
        <Summary label="Refunds" value={`− ${formatMoney(batch.totalRefunds)}`} />
        <Summary label="Product cost" value={`− ${formatMoney(batch.totalProductCost)}`} />
        <Summary label="Original exchanged cost" value={`+ ${formatMoney(batch.totalOriginalExchangedCost)}`} />
        <Summary label="Profit / loss" value={batch.isResolved ? formatMoney(batch.profitLossAmount) : 'Unresolved'} accent />
        <Summary label="Orders" value={String(batch.orderCount)} />
        <Summary label="Last sync" value={batch.lastSyncedAt ? formatDateTime(batch.lastSyncedAt) : 'Never'} />
      </section>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">Order snapshots</h2>
          <p className="text-xs text-muted-foreground">Each row is the immutable financial evidence captured when the order entered the batch.</p>
        </div>
        {batch.staleOrderCount > 0 ? <p className="text-xs font-medium text-warning">{batch.staleOrderCount} snapshot(s) are stale — re-sync to refresh them.</p> : null}
      </div>

      {batch.orders.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-card px-6 py-10 text-center">
          <p className="font-semibold">No orders in this batch</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {editable
              ? `Add eligible ${batch.storeName} orders that are not already in a payment batch.`
              : 'This batch has no order snapshots.'}
          </p>
          {editable ? <Button className="mt-4" onClick={openAddOrders}><Plus className="size-4" /> Add orders</Button> : null}
        </div>
      ) : null}

      {batch.orders.length > 0 ? (<>
      <div className="hidden overflow-x-auto rounded-xl border bg-card xl:block">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-muted/40 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <th className="px-3 py-3">Order</th>
              {COURIER_COLUMNS.map((column) => <th key={column.key} className="px-3 py-3 text-right">{column.label}</th>)}
              <th className="px-3 py-3 text-right">Net received</th>
              <th className="px-3 py-3 text-right">P/L</th>
              <th className="px-3 py-3" />
            </tr>
          </thead>
          <tbody>
            {batch.orders.map((order) => (
              <tr key={order.id} className="border-b last:border-b-0 align-top">
                <td className="px-3 py-3">
                  <Link href={`/orders/${order.orderId}`} className="font-mono font-semibold underline-offset-2 hover:underline">{order.orderCode}</Link>
                  <p className="mt-1 text-xs text-muted-foreground">Snapshot {formatDateTime(order.snapshotAt)}</p>
                  {order.isStale ? <p className="mt-1 text-xs text-warning">{order.staleReason ?? 'Snapshot is stale.'}</p> : null}
                  {!order.resolved ? <p className="mt-1 text-xs text-warning">{order.breakdown.unresolvedReasons.join(' ') || 'Unresolved profit/loss.'}</p> : null}
                </td>
                {COURIER_COLUMNS.map((column) => (
                  <td key={column.key} className="px-3 py-3 text-right tabular-nums">
                    {column.key === 'codDue' && order.breakdown.courier.codDue === null ? '—' : formatMoney(order.breakdown.courier[column.key])}
                  </td>
                ))}
                <td className="px-3 py-3 text-right tabular-nums">{formatMoney(order.netReceived)}</td>
                <td className="px-3 py-3 text-right font-semibold tabular-nums">{order.resolved ? formatMoney(order.profitLoss) : 'Unresolved'}</td>
                <td className="px-3 py-3 text-right">
                  {editable ? <Button size="sm" variant="outline" onClick={() => setRemoveTarget(order)} aria-label={`Remove ${order.orderCode} from the batch`}><X className="size-3.5" /> Remove</Button> : <span className="text-xs text-muted-foreground">—</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="space-y-3 xl:hidden">
        {batch.orders.map((order) => (
          <article key={order.id} className="rounded-xl border bg-card p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <Link href={`/orders/${order.orderId}`} className="font-mono font-semibold underline-offset-2 hover:underline">{order.orderCode}</Link>
                <p className="mt-1 text-xs text-muted-foreground">Snapshot {formatDateTime(order.snapshotAt)}</p>
              </div>
              <div className="text-right">
                <p className="font-semibold tabular-nums">{order.resolved ? formatMoney(order.profitLoss) : 'Unresolved'}</p>
                <p className="text-xs text-muted-foreground">P/L</p>
              </div>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
              {COURIER_COLUMNS.map((column) => (
                <div key={column.key} className="flex justify-between gap-2">
                  <dt className="text-muted-foreground">{column.label}</dt>
                  <dd className="tabular-nums">{column.key === 'codDue' && order.breakdown.courier.codDue === null ? '—' : formatMoney(order.breakdown.courier[column.key])}</dd>
                </div>
              ))}
              <div className="flex justify-between gap-2"><dt className="text-muted-foreground">Net received</dt><dd className="tabular-nums">{formatMoney(order.netReceived)}</dd></div>
            </dl>
            {order.isStale ? <p className="mt-3 text-xs text-warning">{order.staleReason ?? 'Snapshot is stale.'}</p> : null}
            {!order.resolved ? <p className="mt-3 text-xs text-warning">{order.breakdown.unresolvedReasons.join(' ') || 'Unresolved profit/loss.'}</p> : null}
            {editable ? <div className="mt-3 flex justify-end border-t pt-3"><Button size="sm" variant="outline" onClick={() => setRemoveTarget(order)}><X className="size-3.5" /> Remove</Button></div> : null}
          </article>
        ))}
      </div>
      </>) : null}

      <div className="rounded-xl border bg-muted/20 p-4 text-xs text-muted-foreground">
        Net received = Σ collections − Σ charges. P/L = net received − refunds − product cost + original exchanged product cost. Received from courier = courier collected − delivery charge − COD charge; those two charges already appear in Σ charges, so they are never subtracted twice.
      </div>

      <ResponsiveDialog
        open={addOpen}
        onOpenChange={(next) => { if (!next && !pending) { setAddOpen(false); setSelectedOrders(new Set()); } }}
        title="Add orders to this batch"
        description={`Only ${batch.storeName} orders that are eligible for payment batching and not already in a batch can be added. Each one is snapshotted from its current financial records.`}
        mobileDefaultHeight={0.86}
        footer={(
          <>
            <Button type="button" variant="outline" onClick={() => { setAddOpen(false); setSelectedOrders(new Set()); }} disabled={pending}>Cancel</Button>
            <Button type="button" onClick={addOrders} loading={pending} disabled={pending || selectedOrders.size === 0}>
              <Plus className="size-4" /> Add {selectedOrders.size > 0 ? `${selectedOrders.size} ` : ''}order{selectedOrders.size === 1 ? '' : 's'}
            </Button>
          </>
        )}
      >
        <div className="space-y-3">
          <Input
            value={orderQuery}
            onChange={(event) => setOrderQuery(event.target.value)}
            placeholder="Search order number or customer"
            aria-label="Search eligible orders"
            maxLength={120}
          />
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              {loadingCandidates ? 'Loading orders…' : `${eligibleCandidates.length} eligible · ${excludedCandidates} not eligible`}
              {selectedOrders.size > 0 ? ` · ${selectedOrders.size} selected` : ''}
            </span>
            <span className="flex gap-2">
              <button type="button" className="underline underline-offset-2 disabled:opacity-50" disabled={visibleCandidates.length === 0} onClick={() => setSelectedOrders(new Set(eligibleCandidates.map((order) => order.id)))}>Select all</button>
              <button type="button" className="underline underline-offset-2 disabled:opacity-50" disabled={selectedOrders.size === 0} onClick={() => setSelectedOrders(new Set())}>Clear</button>
            </span>
          </div>
          <div className="max-h-[45vh] space-y-1.5 overflow-y-auto pr-1">
            {loadingCandidates ? (
              <p className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">Loading eligible orders…</p>
            ) : visibleCandidates.length === 0 ? (
              <p className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">
                {eligibleCandidates.length === 0
                  ? 'No eligible orders for this store right now. Orders need final line outcomes, a product-cost snapshot and a resolved profit/loss.'
                  : 'No order matches that search.'}
              </p>
            ) : visibleCandidates.map((order) => (
              <label key={order.id} className="flex items-start gap-3 rounded-lg border p-3 text-sm">
                <Checkbox
                  checked={selectedOrders.has(order.id)}
                  onCheckedChange={(checked) => toggleOrder(order.id, checked === true)}
                  aria-label={`Select order ${order.code}`}
                  className="mt-0.5"
                />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                    <span className="font-mono text-sm font-medium">{order.code}</span>
                    <span className="text-xs tabular-nums text-muted-foreground">Net {formatMoney(order.netReceived)}</span>
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    {order.customerName ?? 'Customer not recorded'} · {formatDateTime(order.orderDate)}
                  </span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    Collected {formatMoney(order.totalCollected)} · P/L {order.resolved ? formatMoney(order.profitLoss) : 'Unresolved'}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </div>
      </ResponsiveDialog>

      <ResponsiveDialog
        open={resyncOpen}
        onOpenChange={setResyncOpen}
        title="Re-sync this batch?"
        description="Every order currently in this batch is recalculated from its live collections, charges, refunds and cost snapshots, and its snapshot is replaced. Orders are never added or removed."
        mobileDefaultHeight={0.5}
        footer={(
          <>
            <Button type="button" variant="outline" onClick={() => setResyncOpen(false)} disabled={pending}>Cancel</Button>
            <Button type="button" onClick={resync} loading={pending}><RefreshCw className="size-4" /> Re-sync {batch.orderCount} orders</Button>
          </>
        )}
      >
        <p className="text-sm text-muted-foreground">Batch totals and any open accounting summary are updated in the same transaction. Orders outside this batch are untouched.</p>
      </ResponsiveDialog>

      <ResponsiveDialog
        open={renameOpen}
        onOpenChange={setRenameOpen}
        title="Rename batch"
        description="The reference never changes; the title is for humans."
        mobileDefaultHeight={0.4}
        footer={(
          <>
            <Button type="button" variant="outline" onClick={() => setRenameOpen(false)} disabled={pending}>Cancel</Button>
            <Button type="submit" form="rename-payment-batch" loading={pending}>Save title</Button>
          </>
        )}
      >
        <form id="rename-payment-batch" className="space-y-1.5" onSubmit={rename}>
          <Label htmlFor="payment-batch-rename">Title</Label>
          <Input id="payment-batch-rename" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={160} placeholder="Optional title" />
        </form>
      </ResponsiveDialog>

      <ConfirmDialog
        open={Boolean(removeTarget)}
        onOpenChange={(open) => { if (!open) setRemoveTarget(null); }}
        title="Remove this order from the batch?"
        description={removeTarget ? `${removeTarget.orderCode} will leave this batch and become available for another batch. Batch totals are recalculated immediately.` : undefined}
        confirmLabel="Remove order"
        requireReason
        reasonLabel="Removal reason"
        reasonPlaceholder="Explain why the order is being removed"
        loading={pending}
        onConfirm={removeOrder}
      />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="Delete this payment batch?"
        description="The batch and its order snapshots are deleted. The orders become available for a new batch; their live financial records are not touched."
        effects={batch.accountingBatch ? <span>This batch is attached to {batch.accountingBatch.reference}. Delete is only allowed while that accounting batch is open.</span> : undefined}
        confirmLabel="Delete batch"
        loading={pending}
        onConfirm={remove}
      />
    </div>
  );
}

function Summary({ label, value, accent = false }: { label: string; value: string; accent?: boolean }) {
  return <Card><CardHeader className="pb-1"><CardTitle className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</CardTitle></CardHeader><CardContent><p className={`text-xl font-semibold tabular-nums ${accent ? 'text-primary' : ''}`}>{value}</p></CardContent></Card>;
}
