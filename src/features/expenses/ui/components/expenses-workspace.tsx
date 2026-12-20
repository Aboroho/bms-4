'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Pencil, Plus, Receipt, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { StatusBadge } from '@/components/shared/status-badge';
import { createExpenseAction, deleteExpenseAction, updateExpenseAction } from '@/features/expenses/server/actions';
import { EXPENSE_TYPES, type ExpenseType } from '@/features/expenses/domain/types';
import { formatDateTime } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { generateIdempotencyKey } from '@/lib/utils';

type ExpenseRow = {
  id: string;
  type: ExpenseType;
  amount: string;
  storeId: string;
  store: { id: string; name: string } | null;
  notes: string | null;
  salaryUserId: string | null;
  salaryUser: { id: string; name: string } | null;
  accountingStatus: 'NOT_ACCOUNTED' | 'ACCOUNTED';
  accountingBatchId: string | null;
  accountingBatch: { id: string; reference: string; accountingPeriod: string; accountingStatus: 'NOT_ACCOUNTED' | 'ACCOUNTED' } | null;
  createdByName: string | null;
  updatedByName: string | null;
  createdAt: string;
};

type SalaryUserOption = { id: string; name: string };
type StoreOption = { id: string; name: string; code: string };

const TYPE_LABELS = Object.fromEntries(EXPENSE_TYPES.map((type) => [type.id, type.label])) as Record<ExpenseType, string>;

export function ExpensesWorkspace({
  expenses,
  stores,
  salaryUsers,
  canCreate,
  canEdit,
  canDelete,
}: {
  expenses: ExpenseRow[];
  stores: StoreOption[];
  salaryUsers: SalaryUserOption[];
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [editorOpen, setEditorOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<ExpenseRow | null>(null);
  const [type, setType] = React.useState<ExpenseType>('OTHER');
  const [storeId, setStoreId] = React.useState(stores[0]?.id ?? '');
  const [amount, setAmount] = React.useState('');
  const [notes, setNotes] = React.useState('');
  const [salaryUserId, setSalaryUserId] = React.useState('');
  const [deleteTarget, setDeleteTarget] = React.useState<ExpenseRow | null>(null);
  const idempotencyKey = React.useRef(generateIdempotencyKey());
  const isSalary = type === 'SALARY';
  const canSubmit = Number.isFinite(Number(amount)) && Number(amount) > 0 && Boolean(storeId) && (!isSalary || Boolean(salaryUserId));

  const openCreate = () => {
    setEditing(null);
    setType('OTHER');
    setStoreId(stores[0]?.id ?? '');
    setAmount('');
    setNotes('');
    setSalaryUserId('');
    idempotencyKey.current = generateIdempotencyKey();
    setEditorOpen(true);
  };

  const openEdit = (expense: ExpenseRow) => {
    setEditing(expense);
    setType(expense.type);
    setStoreId(expense.storeId);
    setAmount(expense.amount);
    setNotes(expense.notes ?? '');
    setSalaryUserId(expense.salaryUserId ?? '');
    setEditorOpen(true);
  };

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit || pending) return;
    startTransition(async () => {
      const payload = { type, storeId, amount, notes: notes.trim() || null, salaryUserId: isSalary ? salaryUserId : null };
      const result = editing
        ? await updateExpenseAction({ ...payload, expenseId: editing.id })
        : await createExpenseAction({ ...payload, idempotencyKey: idempotencyKey.current });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(editing ? 'Expense updated.' : 'Expense recorded.');
      setEditorOpen(false);
      router.refresh();
    });
  };

  const confirmDelete = () => {
    if (!deleteTarget) return;
    startTransition(async () => {
      const result = await deleteExpenseAction({ expenseId: deleteTarget.id, confirmed: true });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success('Expense deleted.');
      setDeleteTarget(null);
      router.refresh();
    });
  };

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium">{expenses.length} {expenses.length === 1 ? 'expense' : 'expenses'}</p>
          <p className="text-xs text-muted-foreground">Newest entries appear first. Accounted expenses are locked.</p>
        </div>
        {canCreate ? <Button onClick={openCreate}><Plus className="size-4" /> Add expense</Button> : null}
      </div>

      {expenses.length === 0 ? (
        <div className="rounded-2xl border border-dashed bg-card px-6 py-14 text-center">
          <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-xl bg-muted text-muted-foreground"><Receipt className="size-5" /></div>
          <p className="font-semibold">No expenses recorded yet</p>
          <p className="mt-1 text-sm text-muted-foreground">Add operating expenses to include them in an accounting batch.</p>
          {canCreate ? <Button className="mt-4" variant="outline" onClick={openCreate}><Plus className="size-4" /> Add first expense</Button> : null}
        </div>
      ) : (
        <>
          <div className="hidden overflow-hidden rounded-xl border bg-card md:block">
            <div className="grid grid-cols-[1.05fr_0.9fr_1.2fr_1fr_1.4fr_1fr_1fr_auto] gap-3 border-b bg-muted/40 px-4 py-3 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              <span>Type</span><span>Store</span><span>Amount</span><span>Salary user</span><span>Notes</span><span>Accounting</span><span>Created</span><span className="text-right">Actions</span>
            </div>
            {expenses.map((expense) => (
              <div key={expense.id} className="grid grid-cols-[1.05fr_0.9fr_1.2fr_1fr_1.4fr_1fr_1fr_auto] items-center gap-3 border-b px-4 py-3 text-sm last:border-b-0">
                <span className="font-medium">{TYPE_LABELS[expense.type]}</span>
                <span className="truncate text-muted-foreground">{expense.store?.name ?? '—'}</span>
                <span className="font-semibold tabular-nums">{formatMoney(expense.amount)}</span>
                <span className="truncate text-muted-foreground">{expense.salaryUser?.name ?? '—'}</span>
                <span className="truncate text-muted-foreground" title={expense.notes ?? undefined}>{expense.notes ?? '—'}</span>
                <span>
                  <StatusBadge status={expense.accountingStatus} label={expense.accountingStatus === 'ACCOUNTED' ? 'Accounted' : 'Not Accounted'} />
                  {expense.accountingBatch ? <span className="mt-1 block text-[10px] text-muted-foreground">{expense.accountingBatch.reference}</span> : null}
                </span>
                <span className="text-xs text-muted-foreground">{formatDateTime(expense.createdAt)}</span>
                <ExpenseActions expense={expense} canEdit={canEdit} canDelete={canDelete} onEdit={openEdit} onDelete={setDeleteTarget} />
              </div>
            ))}
          </div>
          <div className="space-y-3 md:hidden">
            {expenses.map((expense) => (
              <article key={expense.id} className="rounded-xl border bg-card p-4 shadow-sm">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold">{TYPE_LABELS[expense.type]}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{expense.store?.name ?? 'No store'} · {formatDateTime(expense.createdAt)}{expense.createdByName ? ` · ${expense.createdByName}` : ''}</p>
                  </div>
                  <p className="shrink-0 font-semibold tabular-nums">{formatMoney(expense.amount)}</p>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <StatusBadge status={expense.accountingStatus} label={expense.accountingStatus === 'ACCOUNTED' ? 'Accounted' : 'Not Accounted'} />
                  {expense.accountingBatch ? <span className="text-xs text-muted-foreground">Batch {expense.accountingBatch.reference}</span> : null}
                  {expense.salaryUser ? <span className="text-xs text-muted-foreground">Salary · {expense.salaryUser.name}</span> : null}
                </div>
                {expense.notes ? <p className="mt-3 whitespace-pre-wrap break-words text-sm text-muted-foreground">{expense.notes}</p> : null}
                {canEdit || canDelete ? <div className="mt-3 flex justify-end border-t pt-3"><ExpenseActions expense={expense} canEdit={canEdit} canDelete={canDelete} onEdit={openEdit} onDelete={setDeleteTarget} /></div> : null}
              </article>
            ))}
          </div>
        </>
      )}

      <ResponsiveDialog
        open={editorOpen}
        onOpenChange={setEditorOpen}
        title={editing ? 'Edit expense' : 'Add expense'}
        description={editing ? 'Update this unaccounted expense entry.' : 'Record an operating expense for a future accounting batch.'}
        mobileDefaultHeight={0.66}
        footer={(
          <>
            <Button type="button" variant="outline" onClick={() => setEditorOpen(false)} disabled={pending}>Cancel</Button>
            <Button type="submit" form="expense-form" loading={pending} disabled={!canSubmit}>{editing ? 'Save changes' : 'Record expense'}</Button>
          </>
        )}
      >
        <form id="expense-form" className="space-y-4" onSubmit={submit}>
          <div className="space-y-1.5">
            <Label htmlFor="expense-store">Store <span className="text-destructive">*</span></Label>
            <Select value={storeId} onValueChange={setStoreId}>
              <SelectTrigger id="expense-store" className="w-full"><SelectValue placeholder="Choose a store" /></SelectTrigger>
              <SelectContent>
                {stores.map((store) => <SelectItem key={store.id} value={store.id}>{store.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">Expenses are store-scoped; an accounting batch only accepts expenses from its own store.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="expense-type">Expense type</Label>
            <Select value={type} onValueChange={(value) => {
              const next = value as ExpenseType;
              setType(next);
              if (next !== 'SALARY') setSalaryUserId('');
            }}>
              <SelectTrigger id="expense-type" className="w-full"><SelectValue placeholder="Choose a type" /></SelectTrigger>
              <SelectContent>
                {EXPENSE_TYPES.map((option) => <SelectItem key={option.id} value={option.id}>{option.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="expense-amount">Amount (৳)</Label>
            <Input id="expense-amount" type="number" inputMode="decimal" min="0.01" step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="0.00" required />
          </div>
          {isSalary ? (
            <div className="space-y-1.5">
              <Label htmlFor="expense-salary-user">System user <span className="text-destructive">*</span></Label>
              <Select value={salaryUserId} onValueChange={setSalaryUserId}>
                <SelectTrigger id="expense-salary-user" className="w-full"><SelectValue placeholder="Choose the employee" /></SelectTrigger>
                <SelectContent>
                  {salaryUsers.map((user) => <SelectItem key={user.id} value={user.id}>{user.name}</SelectItem>)}
                </SelectContent>
              </Select>
              {salaryUsers.length === 0 ? <p className="text-xs text-warning">No active system users are available.</p> : null}
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="expense-notes">Notes <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Textarea id="expense-notes" value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={1000} placeholder="Add context for this expense" />
          </div>
          {editing?.accountingBatch ? <p className="rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">This expense is attached to {editing.accountingBatch.reference}. Its unaccounted batch summary will be refreshed when you save.</p> : null}
        </form>
      </ResponsiveDialog>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}
        title="Delete this expense?"
        description={deleteTarget ? `${TYPE_LABELS[deleteTarget.type]} · ${formatMoney(deleteTarget.amount)}. This cannot be undone.` : undefined}
        confirmLabel="Delete expense"
        loading={pending}
        onConfirm={confirmDelete}
      />
    </>
  );
}

function ExpenseActions({
  expense,
  canEdit,
  canDelete,
  onEdit,
  onDelete,
}: {
  expense: ExpenseRow;
  canEdit: boolean;
  canDelete: boolean;
  onEdit: (expense: ExpenseRow) => void;
  onDelete: (expense: ExpenseRow) => void;
}) {
  if (expense.accountingStatus === 'ACCOUNTED') return <span className="text-xs text-muted-foreground">Locked</span>;
  return (
    <div className="flex items-center justify-end gap-1">
      {canEdit ? <Button size="sm" variant="outline" onClick={() => onEdit(expense)} aria-label={`Edit ${TYPE_LABELS[expense.type]} expense`}><Pencil className="size-3.5" /> Edit</Button> : null}
      {canDelete ? <Button size="sm" variant="destructive-outline" onClick={() => onDelete(expense)} aria-label={`Delete ${TYPE_LABELS[expense.type]} expense`}><Trash2 className="size-3.5" /> Delete</Button> : null}
      {!canEdit && !canDelete ? <span className="text-xs text-muted-foreground">—</span> : null}
    </div>
  );
}
