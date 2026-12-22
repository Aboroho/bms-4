import type { Metadata } from 'next';
import { Receipt } from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';

import { ExpensesWorkspace } from '@/features/expenses/ui/components//expenses-workspace';
import { listExpenseSalaryUsers, listExpenseStores, listExpenses } from '@/features/expenses/server';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Expenses' };

export default async function ExpensesPage() {
  const user = await requirePermission('expenses.view');
  const canCreate = user.isSuperAdmin || can(user, 'expenses.create');
  const canEdit = user.isSuperAdmin || can(user, 'expenses.edit');
  const canDelete = user.isSuperAdmin || can(user, 'expenses.delete');
  const [records, stores, salaryUsers] = await Promise.all([
    listExpenses(user),
    canCreate || canEdit ? listExpenseStores(user) : Promise.resolve([]),
    canCreate || canEdit ? listExpenseSalaryUsers() : Promise.resolve([]),
  ]);
  const expenses = records.map((record) => ({
    ...record,
    amount: record.amount.toString(),
    store: record.store,
    createdAt: record.createdAt.toISOString(),
  }));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Expenses"
        description="Record operating costs and track which entries have been included in an accounting batch."
        badge={<Receipt className="size-5 text-primary" aria-hidden />}
      />
      <ExpensesWorkspace expenses={expenses} stores={stores} salaryUsers={salaryUsers} canCreate={canCreate} canEdit={canEdit} canDelete={canDelete} />
    </div>
  );
}
