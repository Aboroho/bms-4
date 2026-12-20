'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Check, Layers, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { StatusBadge } from '@/components/shared/status-badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { createAccountingBatchAction } from '@/features/accounting-batches/actions';
import { EXPENSE_TYPES } from '@/features/expenses/types';
import { formatDate, formatDateTime } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { generateIdempotencyKey } from '@/lib/utils';

type CourierCandidate = {
  id: string; provider: string; paymentId: string; status: string; paidAt: string | null; amount: string;
  apiTotalCollected: string | null; apiTotalReceived: string | null; profitLossAmount: string;
  totalOrderCount: number | null; matchedOrderCount: number | null; unmatchedOrderCount: number | null; activeOrderCount: number;
};
type InStoreCandidate = { id: string; reference: string; totalCollected: string; profitLossAmount: string; createdAt: string; activeOrderCount: number };
type ExpenseCandidate = { id: string; type: string; amount: string; notes: string | null; salaryUser: { id: string; name: string } | null; createdAt: string };
type BlockedCourierPayment = { id: string; provider: string; paymentId: string; orders: Array<{ id: string; code: string }> };
type Candidates = { courierPayments: CourierCandidate[]; blockedCourierPayments: BlockedCourierPayment[]; inStorePayments: InStoreCandidate[]; expenses: ExpenseCandidate[] };
type BatchRow = {
  id: string; reference: string; accountingPeriod: string; accountingStatus: 'NOT_ACCOUNTED' | 'ACCOUNTED';
  totalInStoreProfitLoss: string; totalCourierPaymentProfitLoss: string; totalExpenses: string; profitLossAmount: string;
  createdByName: string | null; createdAt: string; finalizedAt: string | null; finalizedByName: string | null;
  lastRevertedAt: string | null; lastRevertedByName: string | null; lastReversalReason: string | null;
  counts: { courierPayments: number; inStorePayments: number; expenses: number };
};

const expenseLabel = (type: string) => EXPENSE_TYPES.find((entry) => entry.id === type)?.label ?? type;
const shown = (value: string | null) => value === null ? '—' : formatMoney(value);

export function AccountingBatchesWorkspace({
  batches,
  candidates,
  canCreate,
  defaultPeriod,
}: {
  batches: BatchRow[];
  candidates: Candidates;
  canCreate: boolean;
  defaultPeriod: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [open, setOpen] = React.useState(false);
  const [period, setPeriod] = React.useState(defaultPeriod);
  const [tab, setTab] = React.useState('courier');
  const [query, setQuery] = React.useState('');
  const [courierIds, setCourierIds] = React.useState<Set<string>>(new Set());
  const [inStoreIds, setInStoreIds] = React.useState<Set<string>>(new Set());
  const [expenseIds, setExpenseIds] = React.useState<Set<string>>(new Set());
  const idempotencyKey = React.useRef(generateIdempotencyKey());

  const selectedCourier = candidates.courierPayments.filter((record) => courierIds.has(record.id));
  const selectedInStore = candidates.inStorePayments.filter((record) => inStoreIds.has(record.id));
  const selectedExpenses = candidates.expenses.filter((record) => expenseIds.has(record.id));
  const selectedProfit = selectedCourier.reduce((sum, record) => sum + Number(record.profitLossAmount), 0)
    + selectedInStore.reduce((sum, record) => sum + Number(record.profitLossAmount), 0)
    - selectedExpenses.reduce((sum, record) => sum + Number(record.amount), 0);
  const selectedCount = courierIds.size + inStoreIds.size + expenseIds.size;

  const openCreate = () => {
    setPeriod(defaultPeriod);
    setTab('courier');
    setQuery('');
    setCourierIds(new Set());
    setInStoreIds(new Set());
    setExpenseIds(new Set());
    idempotencyKey.current = generateIdempotencyKey();
    setOpen(true);
  };

  const toggle = (set: Set<string>, setter: React.Dispatch<React.SetStateAction<Set<string>>>, id: string, checked: boolean) => {
    setter((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const submit = () => {
    if (selectedCount === 0 || !period || pending) return;
    startTransition(async () => {
      const result = await createAccountingBatchAction({
        accountingPeriod: period,
        courierPaymentIds: [...courierIds],
        inStorePaymentIds: [...inStoreIds],
        expenseIds: [...expenseIds],
        idempotencyKey: idempotencyKey.current,
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(`Accounting batch ${result.data.reference} created.`);
      setOpen(false);
      router.push(`/accounting-batches/${result.data.id}`);
      router.refresh();
    });
  };

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><p className="text-sm font-medium">{batches.length} {batches.length === 1 ? 'batch' : 'batches'}</p><p className="text-xs text-muted-foreground">Unaccounted batches hold record references; finalization freezes their period summary.</p></div>
        {canCreate ? <Button onClick={openCreate} disabled={candidates.courierPayments.length + candidates.inStorePayments.length + candidates.expenses.length === 0}><Plus className="size-4" /> Create batch</Button> : null}
      </div>

      {canCreate && candidates.blockedCourierPayments.length > 0 ? (
        <section aria-labelledby="blocked-courier-batch-title" className="space-y-2 rounded-xl border border-warning/40 bg-warning/5 p-4">
          <div>
            <h2 id="blocked-courier-batch-title" className="text-sm font-semibold">Courier payments blocked from accounting</h2>
            <p className="mt-1 text-xs text-muted-foreground">Record a delivery charge for every included order before adding these payments to a batch. An explicit 0.00 is valid; missing is not.</p>
          </div>
          <div className="space-y-2">
            {candidates.blockedCourierPayments.map((payment) => (
              <div key={payment.id} className="rounded-lg border bg-background/70 px-3 py-2 text-sm">
                <Link href={`/payments/${payment.id}`} className="font-mono font-medium underline-offset-2 hover:underline">
                  {payment.provider} · {payment.paymentId}
                </Link>
                <span className="ml-2 text-xs text-muted-foreground">{payment.orders.length} order{payment.orders.length === 1 ? '' : 's'} missing a delivery charge:</span>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs">
                  {payment.orders.map((order) => <Link key={order.id} href={`/orders/${order.id}`} className="underline-offset-2 hover:underline">{order.code}</Link>)}
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {batches.length === 0 ? (
        <div className="rounded-2xl border border-dashed bg-card px-6 py-14 text-center">
          <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-xl bg-muted text-muted-foreground"><Layers className="size-5" /></div>
          <p className="font-semibold">No accounting batches yet</p>
          <p className="mt-1 text-sm text-muted-foreground">Create a batch from eligible Not Accounted courier payments, in-store payments, and expenses.</p>
          {canCreate ? <Button className="mt-4" onClick={openCreate} disabled={candidates.courierPayments.length + candidates.inStorePayments.length + candidates.expenses.length === 0}><Plus className="size-4" /> Create first batch</Button> : null}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <div className="hidden grid-cols-[1fr_0.7fr_0.9fr_1.2fr_1.2fr_auto] gap-3 border-b bg-muted/40 px-4 py-3 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground md:grid">
            <span>Reference</span><span>Period</span><span>Summary P/L</span><span>Records</span><span>Status</span><span />
          </div>
          {batches.map((batch) => (
            <Link key={batch.id} href={`/accounting-batches/${batch.id}`} className="group flex flex-col gap-3 border-b px-4 py-4 transition hover:bg-muted/30 last:border-b-0 md:grid md:grid-cols-[1fr_0.7fr_0.9fr_1.2fr_1.2fr_auto] md:items-center">
              <div><p className="font-mono font-semibold group-hover:underline">{batch.reference}</p><p className="text-xs text-muted-foreground">Created {formatDateTime(batch.createdAt)}</p></div>
              <div className="flex justify-between text-sm md:block"><span className="text-muted-foreground md:hidden">Period</span><span>{batch.accountingPeriod}</span></div>
              <div className="flex justify-between text-sm md:block"><span className="text-muted-foreground md:hidden">Summary P/L</span><span className="font-semibold tabular-nums">{formatMoney(batch.profitLossAmount)}</span></div>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground"><span>{batch.counts.courierPayments} courier</span><span>{batch.counts.inStorePayments} in-store</span><span>{batch.counts.expenses} expenses</span></div>
              <div><StatusBadge status={batch.accountingStatus} label={batch.accountingStatus === 'ACCOUNTED' ? 'Accounted' : 'Not Accounted'} />{batch.lastRevertedAt ? <span className="ml-2 text-xs text-warning">Reversed</span> : null}</div>
              <span className="hidden justify-end text-muted-foreground md:flex">›</span>
            </Link>
          ))}
        </div>
      )}

      <ResponsiveDialog
        open={open}
        onOpenChange={setOpen}
        title="Create accounting batch"
        description="Select unbatched Not Accounted records by type. The batch stores references and snapshots only; it does not create journal entries."
        mobileDefaultHeight={0.9}
        maxWidth="max-w-4xl"
        contentClassName="space-y-4"
        footer={(
          <>
            <div className="mr-auto hidden text-xs text-muted-foreground sm:block">{selectedCount} selected · batch P/L {formatMoney(selectedProfit)}</div>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>Cancel</Button>
            <Button type="button" onClick={submit} loading={pending} disabled={!period || selectedCount === 0}><Check className="size-4" /> Create batch ({selectedCount})</Button>
          </>
        )}
      >
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-[1fr_1fr]">
            <div className="space-y-1.5"><Label htmlFor="batch-period">Accounting period</Label><Input id="batch-period" type="month" value={period} onChange={(event) => setPeriod(event.target.value)} required /></div>
            <div className="flex items-end text-xs text-muted-foreground">Reporting period only. No general ledger or journal posting is involved.</div>
          </div>
          <div className="space-y-3">
            <Tabs value={tab} onValueChange={(value) => { setTab(value); setQuery(''); }}>
              <TabsList aria-label="Select records by type" className="w-full sm:w-auto">
                <TabsTrigger value="courier">Courier ({candidates.courierPayments.length}) · {courierIds.size} selected</TabsTrigger>
                <TabsTrigger value="in-store">In-store ({candidates.inStorePayments.length}) · {inStoreIds.size} selected</TabsTrigger>
                <TabsTrigger value="expenses">Expenses ({candidates.expenses.length}) · {expenseIds.size} selected</TabsTrigger>
              </TabsList>
              <div className="mt-3 space-y-3">
                <div className="space-y-1.5"><Label htmlFor="batch-candidate-search">Search this tab</Label><Input id="batch-candidate-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Reference, provider, or notes" /></div>
                <TabsContent value="courier" className="mt-0"><CandidateList
                  records={candidates.courierPayments.filter((record) => `${record.provider} ${record.paymentId}`.toLowerCase().includes(query.trim().toLowerCase()))}
                  selected={courierIds} onToggle={(id, checked) => toggle(courierIds, setCourierIds, id, checked)} empty="No eligible courier payments are available."
                  render={(record) => <>
                    <div className="min-w-0"><p className="truncate font-mono text-sm font-semibold">{record.provider} · {record.paymentId}</p><p className="text-xs text-muted-foreground">{record.paidAt ? formatDate(record.paidAt) : 'No paid date'} · {record.matchedOrderCount ?? record.activeOrderCount}/{record.totalOrderCount ?? record.activeOrderCount} matched{(record.unmatchedOrderCount ?? 0) > 0 ? ` · ${record.unmatchedOrderCount} unmatched` : ''}</p></div>
                    <div className="text-right text-xs tabular-nums"><p className="font-semibold">System P/L {formatMoney(record.profitLossAmount)}</p><p className="text-muted-foreground">API received {shown(record.apiTotalReceived)} · collected {shown(record.apiTotalCollected)}</p></div>
                  </>}
                /></TabsContent>
                <TabsContent value="in-store" className="mt-0"><CandidateList
                  records={candidates.inStorePayments.filter((record) => record.reference.toLowerCase().includes(query.trim().toLowerCase()))}
                  selected={inStoreIds} onToggle={(id, checked) => toggle(inStoreIds, setInStoreIds, id, checked)} empty="No eligible in-store payments are available."
                  render={(record) => <>
                    <div className="min-w-0"><p className="font-mono text-sm font-semibold">{record.reference}</p><p className="text-xs text-muted-foreground">{record.activeOrderCount} linked orders · {formatDateTime(record.createdAt)}</p></div>
                    <div className="text-right text-xs tabular-nums"><p className="font-semibold">System P/L {formatMoney(record.profitLossAmount)}</p><p className="text-muted-foreground">Collected {formatMoney(record.totalCollected)}</p></div>
                  </>}
                /></TabsContent>
                <TabsContent value="expenses" className="mt-0"><CandidateList
                  records={candidates.expenses.filter((record) => `${expenseLabel(record.type)} ${record.notes ?? ''} ${record.salaryUser?.name ?? ''}`.toLowerCase().includes(query.trim().toLowerCase()))}
                  selected={expenseIds} onToggle={(id, checked) => toggle(expenseIds, setExpenseIds, id, checked)} empty="No eligible expenses are available."
                  render={(record) => <>
                    <div className="min-w-0"><p className="font-medium">{expenseLabel(record.type)}{record.salaryUser ? ` · ${record.salaryUser.name}` : ''}</p><p className="truncate text-xs text-muted-foreground">{record.notes ?? 'No notes'} · {formatDateTime(record.createdAt)}</p></div>
                    <p className="font-semibold tabular-nums">{formatMoney(record.amount)}</p>
                  </>}
                /></TabsContent>
              </div>
            </Tabs>
          </div>
          <div className="rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">
            <span className="font-semibold text-foreground">Preview:</span> in-store P/L {formatMoney(selectedInStore.reduce((sum, record) => sum + Number(record.profitLossAmount), 0))} + courier P/L {formatMoney(selectedCourier.reduce((sum, record) => sum + Number(record.profitLossAmount), 0))} − expenses {formatMoney(selectedExpenses.reduce((sum, record) => sum + Number(record.amount), 0))} = <span className="font-semibold text-foreground">{formatMoney(selectedProfit)}</span>.
          </div>
          {(candidates.courierPayments.length === 500 || candidates.inStorePayments.length === 500 || candidates.expenses.length === 500) ? <p className="text-xs text-muted-foreground">Each tab shows up to 500 newest eligible records.</p> : null}
        </div>
      </ResponsiveDialog>
    </>
  );
}

function CandidateList<T extends { id: string }>({
  records,
  selected,
  onToggle,
  empty,
  render,
}: {
  records: T[];
  selected: Set<string>;
  onToggle: (id: string, checked: boolean) => void;
  empty: string;
  render: (record: T) => React.ReactNode;
}) {
  if (records.length === 0) return <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">{empty}</div>;
  return (
    <div className="max-h-[42vh] space-y-2 overflow-y-auto pr-1">
      {records.map((record) => (
        <label key={record.id} className="grid cursor-pointer grid-cols-[auto_1fr] items-center gap-3 rounded-xl border p-3 transition hover:bg-muted/30 has-[:checked]:border-primary/50 has-[:checked]:bg-primary/5 sm:grid-cols-[auto_1fr_auto]">
          <Checkbox checked={selected.has(record.id)} onCheckedChange={(checked) => onToggle(record.id, checked === true)} aria-label={`Select ${record.id}`} />
          {render(record)}
        </label>
      ))}
    </div>
  );
}
