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
import { finalizeAccountingBatchAction, deleteAccountingBatchAction, reverseAccountingBatchAction } from '@/features/accounting-batches/server/actions';
import { EXPENSE_TYPES } from '@/features/expenses/domain/types';
import { formatDateTime } from '@/lib/dates';
import { formatMoney } from '@/lib/money';

const expenseLabel = (type: string) => EXPENSE_TYPES.find((entry) => entry.id === type)?.label ?? type;

type BatchDetails = {
  id: string;
  reference: string;
  accountingPeriod: string;
  accountingStatus: 'NOT_ACCOUNTED' | 'ACCOUNTED';
  totalInStoreProfitLoss: string;
  totalCourierPaymentProfitLoss: string;
  totalExpenses: string;
  profitLossAmount: string;
  createdByName: string | null;
  createdAt: string;
  finalizedAt: string | null;
  finalizedByName: string | null;
  lastRevertedAt: string | null;
  lastRevertedByName: string | null;
  lastReversalReason: string | null;
  courierPayments: Array<{
    id: string; provider: string; paymentId: string; status: string; amount: string;
    apiTotalCollected: string | null; apiTotalReceived: string | null; profitLossAmount: string;
    associations: Array<{ order: { id: string; code: string } }>;
  }>;
  inStorePayments: Array<{
    id: string; reference: string; totalCollected: string; profitLossAmount: string;
    associations: Array<{ order: { id: string; code: string } }>;
  }>;
  expenses: Array<{ id: string; type: string; amount: string; notes: string | null; salaryUser: { id: string; name: string } | null }>;
};

export function AccountingBatchDetailWorkspace({
  batch,
  canFinalize,
  canReverse,
  canDelete,
}: {
  batch: BatchDetails;
  canFinalize: boolean;
  canReverse: boolean;
  canDelete: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [finalizeOpen, setFinalizeOpen] = React.useState(false);
  const [reverseOpen, setReverseOpen] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const accounted = batch.accountingStatus === 'ACCOUNTED';
  const sourceCount = batch.courierPayments.length + batch.inStorePayments.length + batch.expenses.length;

  const finalize = () => startTransition(async () => {
    const result = await finalizeAccountingBatchAction({ batchId: batch.id });
    if (!result.ok) { toast.error(result.error); return; }
    toast.success(`Batch ${batch.reference} finalized at ${formatMoney(result.data.profitLossAmount)} P/L.`);
    setFinalizeOpen(false);
    router.refresh();
  });
  const reverse = (reason: string) => startTransition(async () => {
    const result = await reverseAccountingBatchAction({ batchId: batch.id, reason, confirmed: true });
    if (!result.ok) { toast.error(result.error); return; }
    toast.success(`Batch ${batch.reference} reversed. Its source records are unlocked.`);
    setReverseOpen(false);
    router.refresh();
  });
  const remove = () => startTransition(async () => {
    const result = await deleteAccountingBatchAction({ batchId: batch.id, confirmed: true });
    if (!result.ok) { toast.error(result.error); return; }
    toast.success(`Batch ${batch.reference} deleted; eligible source records were released.`);
    router.push('/accounting-batches');
    router.refresh();
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title={<span className="font-mono">{batch.reference}</span>}
        description={`Accounting period ${batch.accountingPeriod} · Created ${formatDateTime(batch.createdAt)}${batch.createdByName ? ` by ${batch.createdByName}` : ''}.`}
        breadcrumbs={[{ label: 'Accounting Batches', href: '/accounting-batches' }, { label: batch.reference }]}
        badge={<StatusBadge status={batch.accountingStatus} label={accounted ? 'Accounted' : 'Not Accounted'} />}
        actions={(
          <>
            <Button asChild variant="outline"><Link href="/accounting-batches"><ArrowLeft className="size-4" /> All batches</Link></Button>
            {!accounted && canFinalize && sourceCount > 0 ? <Button onClick={() => setFinalizeOpen(true)}><Check className="size-4" /> Finalize batch</Button> : null}
            {accounted && canReverse ? <Button variant="warning" onClick={() => setReverseOpen(true)}><RotateCcw className="size-4" /> Reverse</Button> : null}
            {!accounted && canDelete ? <Button variant="destructive-outline" onClick={() => setDeleteOpen(true)}><Trash2 className="size-4" /> Delete batch</Button> : null}
          </>
        )}
      />

      {accounted ? (
        <div className="flex items-start gap-3 rounded-xl border border-success/30 bg-success/5 p-4 text-sm">
          <LockKeyhole className="mt-0.5 size-4 shrink-0 text-success" />
          <div><p className="font-semibold">Finalized reporting snapshot is locked.</p><p className="mt-1 text-muted-foreground">Finalized {batch.finalizedAt ? formatDateTime(batch.finalizedAt) : '—'}{batch.finalizedByName ? ` by ${batch.finalizedByName}` : ''}. Source figures and associations cannot be changed unless an authorized user reverses this batch.</p></div>
        </div>
      ) : null}
      {batch.lastRevertedAt ? (
        <div className="rounded-xl border border-warning/30 bg-warning/5 p-4 text-sm">
          <p className="font-semibold">Last reversal · {formatDateTime(batch.lastRevertedAt)}{batch.lastRevertedByName ? ` · ${batch.lastRevertedByName}` : ''}</p>
          <p className="mt-1 text-muted-foreground">{batch.lastReversalReason}</p>
          {sourceCount === 0 ? <p className="mt-2 text-xs text-muted-foreground">The prior source records were released for reassociation. The original finalized totals remain here as the reporting snapshot.</p> : null}
        </div>
      ) : null}

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Summary label="In-store payment P/L" value={formatMoney(batch.totalInStoreProfitLoss)} />
        <Summary label="Courier payment P/L" value={formatMoney(batch.totalCourierPaymentProfitLoss)} />
        <Summary label="Expenses" value={`− ${formatMoney(batch.totalExpenses)}`} />
        <Summary label="Batch profit / loss" value={formatMoney(batch.profitLossAmount)} accent />
      </section>

      <div className="grid gap-4 xl:grid-cols-3">
        <SourceCard title="In-store payments" count={batch.inStorePayments.length}>
          {batch.inStorePayments.length === 0 ? <EmptySource /> : batch.inStorePayments.map((payment) => (
            <div key={payment.id} className="space-y-2 rounded-lg border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2"><Link href={`/in-store-payments/${payment.id}`} className="font-mono font-semibold underline-offset-2 hover:underline">{payment.reference}</Link><span className="text-sm font-medium tabular-nums">{formatMoney(payment.profitLossAmount)} P/L</span></div>
              <p className="text-xs text-muted-foreground">Collected {formatMoney(payment.totalCollected)} · {payment.associations.length} associated orders</p>
              <OrderLinks orders={payment.associations.map((association) => association.order)} />
            </div>
          ))}
        </SourceCard>

        <SourceCard title="Courier payments" count={batch.courierPayments.length}>
          {batch.courierPayments.length === 0 ? <EmptySource /> : batch.courierPayments.map((payment) => (
            <div key={payment.id} className="space-y-2 rounded-lg border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2"><Link href={`/payments/${payment.id}`} className="font-mono font-semibold underline-offset-2 hover:underline">{payment.provider} · {payment.paymentId}</Link><span className="text-sm font-medium tabular-nums">{formatMoney(payment.profitLossAmount)} P/L</span></div>
              <p className="text-xs text-muted-foreground">API received {payment.apiTotalReceived === null ? '—' : formatMoney(payment.apiTotalReceived)} · API collected {payment.apiTotalCollected === null ? '—' : formatMoney(payment.apiTotalCollected)} · matched {payment.associations.length}</p>
              <OrderLinks orders={payment.associations.map((association) => association.order)} />
            </div>
          ))}
        </SourceCard>

        <SourceCard title="Expenses" count={batch.expenses.length}>
          {batch.expenses.length === 0 ? <EmptySource /> : batch.expenses.map((expense) => (
            <div key={expense.id} className="flex items-start justify-between gap-3 rounded-lg border p-3">
              <div className="min-w-0"><p className="font-medium">{expenseLabel(expense.type)}{expense.salaryUser ? ` · ${expense.salaryUser.name}` : ''}</p><p className="mt-1 text-xs text-muted-foreground">{expense.notes ?? 'No notes'}</p></div><span className="shrink-0 font-semibold tabular-nums">− {formatMoney(expense.amount)}</span>
            </div>
          ))}
        </SourceCard>
      </div>

      <div className="rounded-xl border bg-muted/20 p-4 text-xs text-muted-foreground">
        Summary rule: in-store P/L + matched-order courier P/L − expenses. Courier API totals remain separate from matched system-order P/L. The batch tracks reporting period and locks source records; it does not post journals or create a general ledger.
      </div>

      <ConfirmDialog
        open={finalizeOpen}
        onOpenChange={setFinalizeOpen}
        title="Finalize this accounting batch?"
        description="The system will revalidate all associated records, refresh unaccounted payment P/L, save the final reporting period summary, and mark the batch and sources Accounted."
        effects={<span>Period <strong>{batch.accountingPeriod}</strong> · final P/L <strong>{formatMoney(batch.profitLossAmount)}</strong>. No journal entries will be created.</span>}
        confirmLabel="Finalize and lock"
        tone="default"
        loading={pending}
        onConfirm={finalize}
      />
      <ConfirmDialog
        open={reverseOpen}
        onOpenChange={setReverseOpen}
        title="Reverse this accounted batch?"
        description="This elevated action unlocks its source records and releases them from the batch. The historical final totals and reversal audit stay on this batch."
        effects={<span>Reason required. Reversal does not post or reverse any journal entries.</span>}
        confirmLabel="Reverse batch"
        requireReason
        reasonLabel="Reversal reason"
        reasonPlaceholder="Explain why the batch is being reversed"
        loading={pending}
        onConfirm={reverse}
      />
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="Delete this unaccounted batch?"
        description="The batch will be removed and its Not Accounted courier payments, in-store payments, and expenses will be released for another batch."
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

function OrderLinks({ orders }: { orders: Array<{ id: string; code: string }> }) {
  if (orders.length === 0) return <span className="text-xs text-muted-foreground">No matched system orders</span>;
  return <div className="flex flex-wrap gap-1.5">{orders.map((order) => <Link key={order.id} href={`/orders/${order.id}`} className="rounded-md bg-muted px-2 py-1 font-mono text-[11px] hover:bg-muted/70">{order.code}</Link>)}</div>;
}
