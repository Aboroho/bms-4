'use server';

import { revalidatePath } from 'next/cache';

import { deleteExpenseSchema, validatedCreateExpenseSchema, validatedUpdateExpenseSchema } from '@/features/expenses/schemas/expenses.schema';
import { createExpense, deleteExpense, updateExpense } from '@/features/expenses/application/commands';
import { storeAction } from '@/lib/action-guard';

const refresh = () => {
  revalidatePath('/expenses');
  revalidatePath('/accounting-batches');
  revalidatePath('/reports');
};

export const createExpenseAction = storeAction({ permissions: ['expenses.create'], schema: validatedCreateExpenseSchema, module: 'expenses', action: 'CREATE', entityType: 'Expense' },
  async ({ input, user }) => {
    const result = await createExpense(user, input);
    refresh();
    return result;
  },
);

export const updateExpenseAction = storeAction({ permissions: ['expenses.edit'], schema: validatedUpdateExpenseSchema, module: 'expenses', action: 'UPDATE', entityType: 'Expense' },
  async ({ input, user }) => {
    const result = await updateExpense(user, input);
    refresh();
    return result;
  },
);

export const deleteExpenseAction = storeAction({ permissions: ['expenses.delete'], schema: deleteExpenseSchema, module: 'expenses', action: 'DELETE', entityType: 'Expense' },
  async ({ input, user }) => {
    await deleteExpense(user, input);
    refresh();
    return { id: input.expenseId };
  },
);
