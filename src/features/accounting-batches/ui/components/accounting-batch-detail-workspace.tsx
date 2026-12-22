'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ArrowLeft, Check, LockKeyhole, RotateCcw, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  deleteAccountingBatchAction,
  finalizeAccountingBatchAction,
  reopenAccountingBatchAction,
} from '@/features/accounting-batches/server/actions';
import { EXPENSE_TYPES } from '@/features/expenses/shared';
import { formatDateTime } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { can } from '@/lib/auth/authorize';

const expenseLabel = (type: string) => EXPENSE_TYPES.find((entry) => entry.id === type)?.label ?? type;

type PaymentBatchSource = {
  id: string;
  reference: string;
  title: string | null;
  totalCollected: string;
  totalCharges: string;
  totalRefunds: string;
  totalProductCost: string;
  profitLossAmount: string;
  isResolved: boolean;
  staleOrderCount: number;
  lastSyncedAt: string | null;
  orderCount: number;
  orders: Array<{ orderCode: string; profitLoss: string | null; resolved: boolean; isStale: boolean }>;
};

type BatchDetails = {
  id: string;
  reference: string;
  accountingPeriod: string;
  accountingStatus: 'NOT_ACCOUNTED' | 'ACCOUNTED';
  storeName: string;
  totalPaymentBatchProfitLoss: string;
  totalExpenses: string;
  profitLossAmount: string;
  createdByName: string | null;
  createdAt: string;
  finalizedAt: string | null;
  finalizedByName: string | null;
  lastRevertedAt: string | null;
  lastRevertedByName: string | null;
  lastReversalReason: string | null;
  paymentBatches: PaymentBatchSource[];
  expenses: Array<{ id: string; type: string; amount: string; notes: string | null; salaryUser: { id: string; name: string } | null }>;
};

export function AccountingBatchDetailWorkspace({
  batch,
  canFinalize,
  canReopen,
  canDelete,
}: {
  batch: BatchDetails;
  canFinalize: boolean;
  canReopen: boolean;
  canDelete: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [finalizeOpen, setFinalizeOpen] = React.useState(false);
  const [reopenOpen, setReopenOpen] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const accounted = batch.accountingStatus === 'ACCOUNTED';
  const sourceCount = batch.paymentBatches.length + batch.expenses.length;
  // A batch with a stale or unresolved payment batch may not be closed.
  const blocked = batch.paymentBatches.filter((source) => !source.isResolved || source.staleOrderCount > 0);

  const finalize = () => startTransition(async () => {
    const result = await finalizeAccountingBatchAction({ batchId: batch.id });
    if (!result.ok) { toast.error(result.error); return; }
    toast.success(`Batch ${batch.reference} finalized at ${formatMoney(result.data.profitLossAmount)} P/L.`);
    setFinalizeOpen(false);
    router.refresh();
  });
  const reopen = (reason: string) => startTransition(async () => {
    const result = await reopenAccountingBatchAction({ batchId: batch.id, reason, confirmed: true });
    if (!result.ok) { toast.error(result.error); return; }
    toast.success(`Batch ${batch.reference} reopened. Its sources were released.`);
    setReopenOpen(false);
    router.refresh();
  });
  const remove = () => startTransition(async () => {
    const result = await deleteAccountingBatchAction({ batchId: batch.id, confirmed: true });
    if (!result.ok) { toast.error(result.error); return; }
    toast.success(`Batch ${batch.reference} deleted; its sources were released.`);
    router.push('/accounting-batches');
    router.refresh();
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title={<span className="font-mono">{batch.reference}</span>}
        description={`${batch.storeName} · accounting period ${batch.accountingPeriod} · created ${formatDateTime(batch.createdAt)}${batch.createdByName ? ` by ${batch.createdByName}` : ''}.`}
        breadcrumbs={[{ label: 'Accounting Batches', href: '/accounting-batches' }, { label: batch.reference }]}
        badge={<StatusBadge status={batch.accountingStatus} label={accounted ? 'Accounted' : 'Not Accounted'} />}
        actions={(
          <>
            <Button asChild variant="outline"><Link href="/accounting-batches"><ArrowLeft className="size-4" /> All batches</Link></Button>
            {!accounted && canFinalize && sourceCount > 0 ? <Button onClick={() => setFinalizeOpen(true)}><Check className="size-4" /> Finalize batch</Button> : null}
            {accounted && canReopen ? <Button variant="warning" onClick={() => setReopenOpen(true)}><RotateCcw className="size-4" /> Reopen</Button> : null}
            {!accounted && canDelete ? <Button variant="destructive-outline" onClick={() => setDeleteOpen(true)}><Trash2 className="size-4" /> Delete batch</Button> : null}
          </>
        )}
      />

      {accounted ? (
        <div className="flex items-start gap-3 rounded-xl border border-success/30 bg-success/5 p-4 text-sm">
          <LockKeyhole className="mt-0.5 size-4 shrink-0 text-success" />
          <div>
            <p className="font-semibold">Finalized batch is locked.</p>
            <p className="mt-1 text-muted-foreground">
              Finalized {batch.finalizedAt ? formatDateTime(batch.finalizedAt) : '—'}{batch.finalizedByName ? ` by ${batch.finalizedByName}` : ''}. Its payment batches cannot be re-synced, edited, removed or deleted, and its expenses cannot change, until an authorized user reopens this batch with a reason.
            </p>
          </div>
        </div>
      ) : null}
      {!accounted && blocked.length > 0 ? (
        <div className="rounded-xl border border-warning/30 bg-warning/5 p-4 text-sm">
          <p className="font-semibold">This batch cannot be finalized yet</p>
          <p className="mt-1 text-muted-foreground">
            {blocked.length} payment batch(es) are unresolved or carry stale order snapshots. Re-sync them from the payment batch page, then finalize.
          </p>
        </div>
      ) : null}
      {batch.lastRevertedAt ? (
        <div className="rounded-xl border border-warning/30 bg-warning/5 p-4 text-sm">
          <p className="font-semibold">Last reopen · {formatDateTime(batch.lastRevertedAt)}{batch.lastRevertedByName ? ` · ${batch.lastRevertedByName}` : ''}</p>
          <p className="mt-1 text-muted-foreground">{batch.lastReversalReason}</p>
          {sourceCount === 0 ? <p className="mt-2 text-xs text-muted-foreground">The released sources may already belong to another batch. The previous finalized totals stay on this batch as its reporting snapshot.</p> : null}
        </div>
      ) : null}

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Summary label="Payment batch P/L" value={formatMoney(batch.totalPaymentBatchProfitLoss)} />
        <Summary label="Expenses" value={`− ${formatMoney(batch.totalExpenses)}`} />
        <Summary label="Batch profit / loss" value={formatMoney(batch.profitLossAmount)} accent />
        <Summary label="Sources" value={`${batch.paymentBatches.length} batches · ${batch.expenses.length} expenses`} />
      </section>

      <div className="grid gap-4 xl:grid-cols-2">
        <SourceCard title="Payment batches" count={batch.paymentBatches.length}>
          {batch.paymentBatches.length === 0 ? <EmptySource /> : batch.paymentBatches.map((source) => (
            <div key={source.id} className="space-y-2 rounded-lg border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Link href={`/payment-batches/${source.id}`} className="font-mono font-semibold underline-offset-2 hover:underline">{source.reference}</Link>
                <span className="text-sm font-medium tabular-nums">{formatMoney(source.profitLossAmount)} P/L</span>
              </div>
              <p className="text-xs text-muted-foreground">
                {source.title ?? 'Untitled batch'} · {source.orderCount} orders · collected {formatMoney(source.totalCollected)} · charges {formatMoney(source.totalCharges)} · refunds {formatMoney(source.totalRefunds)} · product cost {formatMoney(source.totalProductCost)}
              </p>
              {!source.isResolved ? <p className="text-xs text-warning">Unresolved profit/loss on {source.orders.filter((order) => !order.resolved).length} order(s).</p> : null}
              {source.staleOrderCount > 0 ? <p className="text-xs text-warning">{source.staleOrderCount} stale order snapshot(s) — re-sync before finalizing.</p> : null}
              <OrderLinks orders={source.orders.slice(0, 12).map((order) => order.orderCode)} />
            </div>
          ))}
        </SourceCard>

        <SourceCard title="Expenses" count={batch.expenses.length}>
          {batch.expenses.length === 0 ? <EmptySource /> : batch.expenses.map((expense) => (
            <div key={expense.id} className="flex items-start justify-between gap-3 rounded-lg border p-3">
              <div className="min-w-0">
                <p className="font-medium">{expenseLabel(expense.type)}{expense.salaryUser ? ` · ${expense.salaryUser.name}` : ''}</p>
                <p className="mt-1 text-xs text-muted-foreground">{expense.notes ?? 'No notes'}</p>
              </div>
              <span className="shrink-0 font-semibold tabular-nums">− {formatMoney(expense.amount)}</span>
            </div>
          ))}
        </SourceCard>
      </div>

      <div className="rounded-xl border bg-muted/20 p-4 text-xs text-muted-foreground">
        Summary rule: Σ payment batch P/L − Σ expenses. A payment batch P/L is Σ order (net received − refunds − product cost + original exchanged product cost) over its settled orders. Courier COD and delivery charges reduce net received through order charges; they are never double-counted here. This batch locks source records for reporting; it does not post journal entries.
      </div>

      <ConfirmDialog
        open={finalizeOpen}
        onOpenChange={setFinalizeOpen}
        title="Finalize this accounting batch?"
        description="The server revalidates every source, recomputes the summary from the stored snapshots, and locks the batch and its sources."
        effects={<span>Store <strong>{batch.storeName}</strong> · period <strong>{batch.accountingPeriod}</strong> · final P/L <strong>{formatMoney(batch.profitLossAmount)}</strong>.</span>}
        confirmLabel="Finalize and lock"
        tone="default"
        loading={pending}
        onConfirm={finalize}
      />
      <ConfirmDialog
        open={reopenOpen}
        onOpenChange={setReopenOpen}
        title="Reopen this accounted batch?"
        description="Reopening releases its payment batches and expenses so they can be corrected or rebound. The finalized totals and this reopen stay on the batch as audit history."
        effects={<span>A reason is required. Sources are released and expenses return to Not Accounted.</span>}
        confirmLabel="Reopen batch"
        requireReason
        reasonLabel="Reopen reason"
        reasonPlaceholder="Explain why this batch is being reopened"
        loading={pending}
        onConfirm={reopen}
      />
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="Delete this unaccounted batch?"
        description="The batch will be removed and its Not Accounted payment batches and expenses will be released for another batch."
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

function SourceCard({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return <Card><CardHeader className="pb-0"><CardTitle className="flex items-center justify-between text-base">{title}<span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">{count}</span></CardTitle></CardHeader><CardContent className="space-y-2">{children}</CardContent></Card>;
}

function EmptySource() {
  return <p className="rounded-lg border border-dashed p-5 text-center text-xs text-muted-foreground">No source records are attached.</p>;
}

function OrderLinks({ orders }: { orders: string[] }) {
  if (orders.length === 0) return <span className="text-xs text-muted-foreground">No orders</span>;
  return <div className="flex flex-wrap gap-1.5">{orders.map((code) => <span key={code} className="rounded-md bg-muted px-2 py-1 font-mono text-xs">{code}</span>)}</div>;
}
