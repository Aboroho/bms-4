import 'server-only';
import { Prisma } from '@prisma/client';

import { prisma } from '@/lib/db';
import { ForbiddenError } from '@/lib/errors';
import type { PermissionKey } from '@/lib/permissions';
import { can } from '@/lib/auth/authorize';
import { assignedStoreIds } from '@/lib/auth/session';
import { type SessionUser } from '@/lib/auth/session';

export async function listExpenses(user: SessionUser): Promise<ExpenseRecord[]> {
  requireExpensePermission(user, 'expenses.view');
  return prisma.expense.findMany({
    // Administrators see every store; everyone else only their assigned stores.
    where: user.isSuperAdmin ? {} : { storeId: { in: assignedStoreIds(user) } },
    select: EXPENSE_SELECT,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
}

export async function listExpenseStores(user: SessionUser): Promise<Array<{ id: string; name: string; code: string }>> {
  requireExpensePermission(user, 'expenses.view');
  return prisma.store.findMany({
    where: { isActive: true, deletedAt: null, ...(user.isSuperAdmin ? {} : { id: { in: assignedStoreIds(user) } }) },
    select: { id: true, name: true, code: true },
    orderBy: { name: 'asc' },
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
  storeId: true,
  store: { select: { id: true, name: true } },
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
  if (!can(user, permission)) {
    throw new ForbiddenError(`You need the "${permission}" permission to manage expenses.`);
  }
}
