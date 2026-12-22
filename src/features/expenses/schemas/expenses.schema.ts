import { z } from 'zod';
import { idempotencyKey, optionalText, requiredMoney } from '@/lib/validation/primitives';
import { EXPENSE_TYPE_VALUES } from '@/features/expenses/domain/types';
import { can } from '@/lib/auth/authorize';

export const expenseTypeSchema = z.enum(EXPENSE_TYPE_VALUES);

const expenseFields = z.object({
  type: expenseTypeSchema,
  storeId: z.string().trim().min(1, 'Choose a store'),
  amount: requiredMoney.refine((value) => Number(value) > 0, 'Expense amount must be greater than zero.'),
  notes: optionalText(1000),
  salaryUserId: z.string().trim().min(1).nullable().optional().transform((value) => value || null),
});

function salaryUserRequired(value: z.infer<typeof expenseFields>, context: z.RefinementCtx) {
  if (value.type === 'SALARY' && !value.salaryUserId) {
    context.addIssue({ code: 'custom', path: ['salaryUserId'], message: 'Choose a system user for salary expenses.' });
  }
  if (value.type !== 'SALARY' && value.salaryUserId) {
    context.addIssue({ code: 'custom', path: ['salaryUserId'], message: 'Only salary expenses can be associated with a system user.' });
  }
}

export const createExpenseSchema = expenseFields.extend({ idempotencyKey });
export const updateExpenseSchema = expenseFields.extend({ expenseId: z.string().min(1) });
export const deleteExpenseSchema = z.object({ expenseId: z.string().min(1), confirmed: z.literal(true) });

export const validatedCreateExpenseSchema = createExpenseSchema.superRefine(salaryUserRequired);
export const validatedUpdateExpenseSchema = updateExpenseSchema.superRefine(salaryUserRequired);
