import 'server-only';

import { Prisma } from '@prisma/client';
import { recordActivity } from '@/lib/activity';
import { type SessionUser } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { isUniqueConstraintError } from '@/lib/db-utils';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { hasPermission, type PermissionKey } from '@/lib/permissions';
import { refreshAccountingBatchSummary } from '@/features/financials/application/workflows/recalculation';
import { deleteExpenseSchema, validatedCreateExpenseSchema, validatedUpdateExpenseSchema } from '@/features/expenses/schemas/expenses.schema';

const EXPENSE_SELECT = {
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

type ExpenseRecord = Prisma.ExpenseGetPayload<{ select: typeof EXPENSE_SELECT }>;
function requireExpensePermission(user: SessionUser, permission: PermissionKey): void {
  if (!user.isAdministrator && !hasPermission(user.permissions, permission)) {
    throw new ForbiddenError(`You need the "${permission}" permission to manage expenses.`);
  }
}

function assertMutable(expense: { accountingStatus: string }): void {
  if (expense.accountingStatus === 'ACCOUNTED') {
    throw new ConflictError('This expense is locked because it has been accounted.');
  }
}

async function validateSalaryUser(salaryUserId: string | null): Promise<void> {
  if (!salaryUserId) return;
  const user = await prisma.user.findUnique({ where: { id: salaryUserId }, select: { id: true, isActive: true } });
  if (!user || !user.isActive) throw new ValidationError('Choose an active system user for this salary expense.');
}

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

export async function createExpense(user: SessionUser, raw: unknown): Promise<ExpenseRecord> {
  requireExpensePermission(user, 'expenses.create');
  const input = validatedCreateExpenseSchema.parse(raw);
  await validateSalaryUser(input.salaryUserId ?? null);

  return prisma.$transaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'expense.create');
    let expense: ExpenseRecord;
    try {
      expense = await tx.expense.create({
        data: {
          type: input.type,
          amount: input.amount,
          notes: input.notes,
          salaryUserId: input.salaryUserId ?? null,
          createdById: user.id,
          createdByName: user.name,
        },
        select: EXPENSE_SELECT,
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) throw new ConflictError('This expense conflicts with an existing record.');
      throw error;
    }
    if (input.idempotencyKey) {
      await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey, scope: 'expense.create' }, data: { resultRef: expense.id } });
    }
    await recordActivity(tx, user, {
      module: 'expenses',
      action: 'EXPENSE_CREATED',
      entityType: 'Expense',
      entityId: expense.id,
      reason: input.notes,
      afterData: { type: expense.type, amount: expense.amount.toString(), salaryUserId: expense.salaryUserId },
    });
    return expense;
  });
}

export async function updateExpense(user: SessionUser, raw: unknown): Promise<ExpenseRecord> {
  requireExpensePermission(user, 'expenses.edit');
  const input = validatedUpdateExpenseSchema.parse(raw);
  await validateSalaryUser(input.salaryUserId ?? null);

  return prisma.$transaction(async (tx) => {
    const current = await tx.expense.findUnique({ where: { id: input.expenseId }, select: EXPENSE_SELECT });
    if (!current) throw new NotFoundError('Expense');
    assertMutable(current);
    const changed = await tx.expense.updateMany({
      where: { id: current.id, accountingStatus: 'NOT_ACCOUNTED' },
      data: {
        type: input.type,
        amount: input.amount,
        notes: input.notes,
        salaryUserId: input.salaryUserId ?? null,
        updatedById: user.id,
        updatedByName: user.name,
      },
    });
    if (changed.count !== 1) throw new ConflictError('This expense was accounted while it was being edited. Reload before trying again.');
    const updated = await tx.expense.findUniqueOrThrow({ where: { id: current.id }, select: EXPENSE_SELECT });
    await recordActivity(tx, user, {
      module: 'expenses',
      action: 'EXPENSE_UPDATED',
      entityType: 'Expense',
      entityId: updated.id,
      reason: input.notes,
      beforeData: { type: current.type, amount: current.amount.toString(), notes: current.notes, salaryUserId: current.salaryUserId },
      afterData: { type: updated.type, amount: updated.amount.toString(), notes: updated.notes, salaryUserId: updated.salaryUserId },
    });
    if (current.accountingBatchId) await refreshAccountingBatchSummary(tx, current.accountingBatchId);
    return updated;
  });
}

export async function deleteExpense(user: SessionUser, raw: unknown): Promise<void> {
  requireExpensePermission(user, 'expenses.delete');
  const input = deleteExpenseSchema.parse(raw);
  await prisma.$transaction(async (tx) => {
    const current = await tx.expense.findUnique({ where: { id: input.expenseId }, select: EXPENSE_SELECT });
    if (!current) throw new NotFoundError('Expense');
    assertMutable(current);
    const deleted = await tx.expense.deleteMany({ where: { id: current.id, accountingStatus: 'NOT_ACCOUNTED' } });
    if (deleted.count !== 1) throw new ConflictError('This expense was accounted while it was being deleted.');
    await recordActivity(tx, user, {
      module: 'expenses',
      action: 'EXPENSE_DELETED',
      entityType: 'Expense',
      entityId: current.id,
      reason: current.notes,
      beforeData: { type: current.type, amount: current.amount.toString(), notes: current.notes, salaryUserId: current.salaryUserId },
    });
    if (current.accountingBatchId) await refreshAccountingBatchSummary(tx, current.accountingBatchId);
  });
}
