import 'server-only';
import { Prisma } from '@prisma/client';
import { type SessionUser } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { ForbiddenError } from '@/lib/errors';
import { hasPermission, type PermissionKey } from '@/lib/permissions';

export async function listExpenses(user: SessionUser): Promise<ExpenseRecord[]> {
  requireExpensePermission(user, 'expenses.view');
  return prisma.expense.findMany({
    select: EXPENSE_SELECT,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
}

export async function listExpenseSalaryUsers(): Promise<Array<{ id: string; name: string }>> {
  return prisma.user.findMany({
    where: { isActive: true },
    orderBy: { name: 'asc' },
    select: { id: true, name: true },
  });
}

export const EXPENSE_SELECT = {
  id: true,
  type: true,
  amount: true,
  notes: true,
  salaryUserId: true,
  salaryUser: { select: { id: true, name: true } },
  accountingStatus: true,
  accountingBatchId: true,
  accountingBatch: { select: { id: true, reference: true, accountingPeriod: true, accountingStatus: true } },
  createdById: true,
  createdByName: true,
  updatedById: true,
  updatedByName: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.ExpenseSelect;

export type ExpenseRecord = Prisma.ExpenseGetPayload<{ select: typeof EXPENSE_SELECT }>;

export function requireExpensePermission(user: SessionUser, permission: PermissionKey): void {
  if (!user.isAdministrator && !hasPermission(user.permissions, permission)) {
    throw new ForbiddenError(`You need the "${permission}" permission to manage expenses.`);
  }
}
