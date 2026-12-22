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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { StatusBadge } from '@/components/shared/status-badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { createAccountingBatchAction } from '@/features/accounting-batches/server/actions';
import { EXPENSE_TYPES } from '@/features/expenses/shared';
import { formatDate, formatDateTime } from '@/lib/dates';
import { formatMoney, sum } from '@/lib/money';
import { generateIdempotencyKey } from '@/lib/utils';
import { can } from '@/lib/auth/authorize';

type PaymentBatchCandidate = {
  id: string;
  reference: string;
  title: string | null;
  storeId: string;
  totalCollected: string;
  profitLossAmount: string;
  isResolved: boolean;
  staleOrderCount: number;
  orderCount: number;
  eligible: boolean;
  createdAt: string;
  createdByName: string | null;
};
type ExpenseCandidate = {
  id: string;
  type: string;
  amount: string;
  notes: string | null;
  storeId: string;
  salaryUser: { id: string; name: string } | null;
  createdAt: string;
  eligible: boolean;
};
type StoreOption = { id: string; name: string; code: string };
type Candidates = { stores: StoreOption[]; paymentBatches: PaymentBatchCandidate[]; expenses: ExpenseCandidate[] };
type BatchRow = {
  id: string;
  reference: string;
  accountingPeriod: string;
  accountingStatus: 'NOT_ACCOUNTED' | 'ACCOUNTED';
  storeId: string;
  store: { name: string } | null;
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
  counts: { paymentBatches: number; expenses: number };
};

const expenseLabel = (type: string) => EXPENSE_TYPES.find((entry) => entry.id === type)?.label ?? type;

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
  const [storeId, setStoreId] = React.useState(candidates.stores[0]?.id ?? '');
  const [tab, setTab] = React.useState('payment-batches');
  const [query, setQuery] = React.useState('');
  const [paymentBatchIds, setPaymentBatchIds] = React.useState<Set<string>>(new Set());
  const [expenseIds, setExpenseIds] = React.useState<Set<string>>(new Set());
  const idempotencyKey = React.useRef(generateIdempotencyKey());

  // Sources are store-scoped, so the list narrows to the chosen store.
  const storeBatches = candidates.paymentBatches.filter((record) => record.storeId === storeId);
  const storeExpenses = candidates.expenses.filter((record) => record.storeId === storeId);
  const selectedBatches = storeBatches.filter((record) => paymentBatchIds.has(record.id));
  const selectedExpenses = storeExpenses.filter((record) => expenseIds.has(record.id));
  const selectedProfit = sum(selectedBatches.map((record) => record.profitLossAmount)).minus(sum(selectedExpenses.map((record) => record.amount)));
  const selectedCount = paymentBatchIds.size + expenseIds.size;
  const eligibleCount = candidates.paymentBatches.filter((record) => record.eligible).length + candidates.expenses.length;

  const openCreate = () => {
    setPeriod(defaultPeriod);
    setStoreId(candidates.stores[0]?.id ?? '');
    setTab('payment-batches');
    setQuery('');
    setPaymentBatchIds(new Set());
    setExpenseIds(new Set());
    idempotencyKey.current = generateIdempotencyKey();
    setOpen(true);
  };

  const changeStore = (nextStoreId: string) => {
    setStoreId(nextStoreId);
    setPaymentBatchIds(new Set());
    setExpenseIds(new Set());
    setQuery('');
  };

  const toggle = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, id: string, checked: boolean) => {
    setter((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const submit = () => {
    if (selectedCount === 0 || !period || !storeId || pending) return;
    startTransition(async () => {
      const result = await createAccountingBatchAction({
        accountingPeriod: period,
        storeId,
        paymentBatchIds: [...paymentBatchIds],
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

  const matches = (haystack: string) => haystack.toLowerCase().includes(query.trim().toLowerCase());

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium">{batches.length} {batches.length === 1 ? 'batch' : 'batches'}</p>
          <p className="text-xs text-muted-foreground">Batches group resolved payment batches and store expenses. Finalizing freezes the period summary.</p>
        </div>
        {canCreate ? <Button onClick={openCreate} disabled={eligibleCount === 0}><Plus className="size-4" /> Create batch</Button> : null}
      </div>

      {batches.length === 0 ? (
        <div className="rounded-2xl border border-dashed bg-card px-6 py-14 text-center">
          <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-xl bg-muted text-muted-foreground"><Layers className="size-5" /></div>
          <p className="font-semibold">No accounting batches yet</p>
          <p className="mt-1 text-sm text-muted-foreground">Create a batch from resolved payment batches and unaccounted expenses of one store.</p>
          {canCreate ? <Button className="mt-4" onClick={openCreate} disabled={eligibleCount === 0}><Plus className="size-4" /> Create first batch</Button> : null}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <div className="hidden grid-cols-[1fr_0.7fr_0.7fr_0.9fr_1fr_1.1fr_auto] gap-3 border-b bg-muted/40 px-4 py-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground md:grid">
            <span>Reference</span><span>Store</span><span>Period</span><span>Summary P/L</span><span>Expenses</span><span>Status</span><span />
          </div>
          {batches.map((batch) => (
            <Link key={batch.id} href={`/accounting-batches/${batch.id}`} className="group flex flex-col gap-3 border-b px-4 py-4 transition hover:bg-muted/30 last:border-b-0 md:grid md:grid-cols-[1fr_0.7fr_0.7fr_0.9fr_1fr_1.1fr_auto] md:items-center">
              <div><p className="font-mono font-semibold group-hover:underline">{batch.reference}</p><p className="text-xs text-muted-foreground">Created {formatDateTime(batch.createdAt)}</p></div>
              <div className="flex justify-between text-sm md:block"><span className="text-muted-foreground md:hidden">Store</span><span className="truncate">{batch.store?.name ?? '—'}</span></div>
              <div className="flex justify-between text-sm md:block"><span className="text-muted-foreground md:hidden">Period</span><span>{batch.accountingPeriod}</span></div>
              <div className="flex justify-between text-sm md:block"><span className="text-muted-foreground md:hidden">Summary P/L</span><span className="font-semibold tabular-nums">{formatMoney(batch.profitLossAmount)}</span></div>
              <div className="flex justify-between text-xs text-muted-foreground md:block"><span className="md:hidden">Expenses</span><span>− {formatMoney(batch.totalExpenses)}</span></div>
              <div><StatusBadge status={batch.accountingStatus} label={batch.accountingStatus === 'ACCOUNTED' ? 'Accounted' : 'Not Accounted'} />{batch.lastRevertedAt ? <span className="ml-2 text-xs text-warning">Reopened</span> : null}</div>
              <span className="hidden justify-end text-muted-foreground md:flex">›</span>
            </Link>
          ))}
        </div>
      )}

      <ResponsiveDialog
        open={open}
        onOpenChange={setOpen}
        title="Create accounting batch"
        description="Pick one store, then select its resolved payment batches and unaccounted expenses. The batch stores references and snapshots only."
        mobileDefaultHeight={0.9}
        maxWidth="max-w-4xl"
        contentClassName="space-y-4"
        footer={(
          <>
            <div className="mr-auto hidden text-xs text-muted-foreground sm:block">{selectedCount} selected · batch P/L {formatMoney(selectedProfit)}</div>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>Cancel</Button>
            <Button type="button" onClick={submit} loading={pending} disabled={!period || !storeId || selectedCount === 0}><Check className="size-4" /> Create batch ({selectedCount})</Button>
          </>
        )}
      >
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="batch-store">Store</Label>
              <Select value={storeId} onValueChange={changeStore}>
                <SelectTrigger id="batch-store" className="w-full"><SelectValue placeholder="Choose a store" /></SelectTrigger>
                <SelectContent>
                  {candidates.stores.map((store) => <SelectItem key={store.id} value={store.id}>{store.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="batch-period">Accounting period</Label>
              <Input id="batch-period" type="month" value={period} onChange={(event) => setPeriod(event.target.value)} required />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">A batch may only contain sources from one store; cross-store selection is rejected by the server.</p>
          <div className="space-y-3">
            <Tabs value={tab} onValueChange={(value) => { setTab(value); setQuery(''); }}>
              <TabsList aria-label="Select records by type" className="w-full sm:w-auto">
                <TabsTrigger value="payment-batches">Payment batches ({storeBatches.length}) · {paymentBatchIds.size} selected</TabsTrigger>
                <TabsTrigger value="expenses">Expenses ({storeExpenses.length}) · {expenseIds.size} selected</TabsTrigger>
              </TabsList>
              <div className="mt-3 space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="batch-candidate-search">Search this tab</Label>
                  <Input id="batch-candidate-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Reference, title, or notes" />
                </div>
                <TabsContent value="payment-batches" className="mt-0">
                  <CandidateList
                    records={storeBatches.filter((record) => matches(`${record.reference} ${record.title ?? ''} ${record.createdByName ?? ''}`))}
                    selected={paymentBatchIds}
                    onToggle={(id, checked) => toggle(setPaymentBatchIds, id, checked)}
                    empty="No unaccounted payment batches are available for this store."
                    render={(record) => (
                      <>
                        <div className="min-w-0">
                          <p className="truncate font-mono text-sm font-semibold">{record.reference}</p>
                          <p className="text-xs text-muted-foreground">{record.title ?? 'Untitled batch'} · {record.orderCount} orders · created {formatDate(record.createdAt)}</p>
                          {!record.eligible ? (
                            <p className="mt-1 text-xs text-warning">
                              {record.orderCount === 0
                                ? 'Cannot be accounted: it has no orders.'
                                : !record.isResolved
                                  ? 'Cannot be accounted: some orders have an unresolved profit/loss.'
                                  : `Cannot be accounted: ${record.staleOrderCount} order snapshot(s) are stale — re-sync first.`}
                            </p>
                          ) : null}
                        </div>
                        <div className="text-right text-xs tabular-nums">
                          <p className="font-semibold">P/L {formatMoney(record.profitLossAmount)}</p>
                          <p className="text-muted-foreground">Collected {formatMoney(record.totalCollected)}</p>
                        </div>
                      </>
                    )}
                  />
                </TabsContent>
                <TabsContent value="expenses" className="mt-0">
                  <CandidateList
                    records={storeExpenses.filter((record) => matches(`${expenseLabel(record.type)} ${record.notes ?? ''} ${record.salaryUser?.name ?? ''}`))}
                    selected={expenseIds}
                    onToggle={(id, checked) => toggle(setExpenseIds, id, checked)}
                    empty="No unaccounted expenses are available for this store."
                    render={(record) => (
                      <>
                        <div className="min-w-0">
                          <p className="font-medium">{expenseLabel(record.type)}{record.salaryUser ? ` · ${record.salaryUser.name}` : ''}</p>
                          <p className="truncate text-xs text-muted-foreground">{record.notes ?? 'No notes'} · {formatDateTime(record.createdAt)}</p>
                        </div>
                        <p className="font-semibold tabular-nums">{formatMoney(record.amount)}</p>
                      </>
                    )}
                  />
                </TabsContent>
              </div>
            </Tabs>
          </div>
          <div className="rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">
            <span className="font-semibold text-foreground">Preview:</span> payment batch P/L {formatMoney(sum(selectedBatches.map((record) => record.profitLossAmount)))} − expenses {formatMoney(sum(selectedExpenses.map((record) => record.amount)))} = <span className="font-semibold text-foreground">{formatMoney(selectedProfit)}</span>.
            Unresolved or stale payment batches must be re-synced before they can be accounted.
          </div>
          {(candidates.paymentBatches.length === 500 || candidates.expenses.length === 500) ? <p className="text-xs text-muted-foreground">Each tab shows up to 500 newest unbatched records.</p> : null}
        </div>
      </ResponsiveDialog>
    </>
  );
}

function CandidateList<T extends { id: string; eligible?: boolean }>({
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
      {records.map((record) => {
        // Ineligible records stay visible but cannot be selected.
        const selectable = record.eligible !== false;
        return (
          <label
            key={record.id}
            aria-disabled={!selectable}
            className={`grid grid-cols-[auto_1fr] items-center gap-3 rounded-xl border p-3 transition sm:grid-cols-[auto_1fr_auto] ${selectable ? 'cursor-pointer hover:bg-muted/30 has-[:checked]:border-primary/50 has-[:checked]:bg-primary/5' : 'cursor-not-allowed opacity-60'}`}
          >
            <Checkbox
              checked={selected.has(record.id)}
              disabled={!selectable}
              onCheckedChange={(checked) => { if (selectable) onToggle(record.id, checked === true); }}
              aria-label={`Select ${record.id}`}
            />
            {render(record)}
          </label>
        );
      })}
    </div>
  );
}
