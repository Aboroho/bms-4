import 'server-only';
import { recordActivity } from '@/lib/activity';

import { ForbiddenError } from '@/lib/errors';
import { prisma } from '@/lib/db';
import { isUniqueConstraintError } from '@/lib/db-utils';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { refreshAccountingBatchSummary } from '@/features/financials/server';
import { deleteExpenseSchema, validatedCreateExpenseSchema, validatedUpdateExpenseSchema } from '@/features/expenses/schemas/expenses.schema';
import { EXPENSE_SELECT, ExpenseRecord, requireExpensePermission } from './queries';
import { hasStoreAccess } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';

export async function createExpense(user: SessionUser, raw: unknown): Promise<ExpenseRecord> {
  requireExpensePermission(user, 'expenses.create');
  const input = validatedCreateExpenseSchema.parse(raw);
  if (!hasStoreAccess(user, input.storeId)) throw new ForbiddenError('You do not have access to that store.');
  await validateStore(input.storeId);
  await validateSalaryUser(input.salaryUserId ?? null);

  return prisma.$transaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'expense.create');
    let expense: ExpenseRecord;
    try {
      expense = await tx.expense.create({
        data: {
          type: input.type,
          amount: input.amount,
          storeId: input.storeId,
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
      storeId: expense.storeId,
      afterData: { type: expense.type, amount: expense.amount.toString(), salaryUserId: expense.salaryUserId, storeId: expense.storeId },
    });
    return expense;
  });
}

export async function updateExpense(user: SessionUser, raw: unknown): Promise<ExpenseRecord> {
  requireExpensePermission(user, 'expenses.edit');
  const input = validatedUpdateExpenseSchema.parse(raw);
  if (!hasStoreAccess(user, input.storeId)) throw new ForbiddenError('You do not have access to that store.');
  await validateStore(input.storeId);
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
        storeId: input.storeId,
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
      storeId: updated.storeId,
      beforeData: { type: current.type, amount: current.amount.toString(), notes: current.notes, salaryUserId: current.salaryUserId, storeId: current.storeId },
      afterData: { type: updated.type, amount: updated.amount.toString(), notes: updated.notes, salaryUserId: updated.salaryUserId, storeId: updated.storeId },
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
      storeId: current.storeId,
      reason: current.notes,
      beforeData: { type: current.type, amount: current.amount.toString(), notes: current.notes, salaryUserId: current.salaryUserId, storeId: current.storeId },
    });
    if (current.accountingBatchId) await refreshAccountingBatchSummary(tx, current.accountingBatchId);
  });
}

function assertMutable(expense: { accountingStatus: string }): void {
  if (expense.accountingStatus === 'ACCOUNTED') {
    throw new ConflictError('This expense is locked because it has been accounted.');
  }
}

async function validateStore(storeId: string): Promise<void> {
  const store = await prisma.store.findUnique({ where: { id: storeId }, select: { id: true, isActive: true, deletedAt: true } });
  if (!store || !store.isActive || store.deletedAt) throw new ValidationError('Choose an active store.');
}

async function validateSalaryUser(salaryUserId: string | null): Promise<void> {
  if (!salaryUserId) return;
  const user = await prisma.user.findUnique({ where: { id: salaryUserId }, select: { id: true, isActive: true } });
  if (!user || !user.isActive) throw new ValidationError('Choose an active system user for this salary expense.');
}
