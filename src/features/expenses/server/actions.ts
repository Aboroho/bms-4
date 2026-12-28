'use server';

import { revalidatePath } from 'next/cache';

import { deleteExpenseSchema, validatedCreateExpenseSchema, validatedUpdateExpenseSchema } from '@/features/expenses/schemas/expenses.schema';
import { createExpense, deleteExpense, updateExpense } from '@/features/expenses/application/commands';
import { resourceStoreAction, storeAction } from '@/lib/action-guard';
import { prisma } from '@/lib/db';

const refresh = () => {
  revalidatePath('/expenses');
  revalidatePath('/accounting-batches');
  revalidatePath('/reports');
};

/** The store that currently owns the expense addressed by the payload. */
async function expenseStoreFromInput(input: { expenseId?: unknown }): Promise<string | null> {
  if (typeof input?.expenseId !== 'string' || !input.expenseId) return null;
  const expense = await prisma.expense.findUnique({ where: { id: input.expenseId }, select: { storeId: true } });
  return expense?.storeId ?? null;
}

/**
 * Updating may also MOVE the expense to another store, so both the current
 * store and the destination store must grant the permission.
 */
async function expenseUpdateStoresFromInput(input: { expenseId?: unknown; storeId?: unknown }): Promise<string[]> {
  const current = await expenseStoreFromInput(input);
  const destination = typeof input?.storeId === 'string' && input.storeId ? input.storeId : null;
  return [...new Set([current, destination].filter((value): value is string => Boolean(value)))];
}

export const createExpenseAction = storeAction({ permissions: ['expenses.create'], schema: validatedCreateExpenseSchema, module: 'expenses', action: 'CREATE', entityType: 'Expense', targetStoreFromInput: (input) => input.storeId },
  async ({ input, user }) => {
    const result = await createExpense(user, input);
    refresh();
    return result;
  },
);

export const updateExpenseAction = resourceStoreAction({ permissions: ['expenses.edit'], schema: validatedUpdateExpenseSchema, module: 'expenses', action: 'UPDATE', entityType: 'Expense', resourceStoreFromInput: expenseUpdateStoresFromInput },
  async ({ input, user }) => {
    const result = await updateExpense(user, input);
    refresh();
    return result;
  },
);

export const deleteExpenseAction = resourceStoreAction({ permissions: ['expenses.delete'], schema: deleteExpenseSchema, module: 'expenses', action: 'DELETE', entityType: 'Expense', resourceStoreFromInput: expenseStoreFromInput },
  async ({ input, user }) => {
    await deleteExpense(user, input);
    refresh();
    return { id: input.expenseId };
  },
);
