'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import {
  accountingBatchIdSchema,
  createAccountingBatchSchema,
  deleteAccountingBatchSchema,
  reverseAccountingBatchSchema,
} from '@/features/accounting-batches/schemas/accounting-batches.schema';
import { createAccountingBatch, deleteAccountingBatch, finalizeAccountingBatch, reverseAccountingBatch } from '@/features/accounting-batches/application/commands';

function refresh(batchId?: string) {
  revalidatePath('/accounting-batches');
  revalidatePath('/payments');
  revalidatePath('/in-store-payments');
  revalidatePath('/expenses');
  revalidatePath('/orders');
  revalidatePath('/reports');
  if (batchId) revalidatePath(`/accounting-batches/${batchId}`);
}

export const createAccountingBatchAction = guardedAction(
  { permissions: ['accounting_batches.create'], schema: createAccountingBatchSchema, module: 'accounting_batches', action: 'CREATE', entityType: 'AccountingBatch' },
  async ({ input, user }) => {
    const result = await createAccountingBatch(user, input);
    refresh(result.id);
    return result;
  },
);

export const finalizeAccountingBatchAction = guardedAction(
  { permissions: ['accounting_batches.finalize'], schema: accountingBatchIdSchema, module: 'accounting_batches', action: 'FINALIZE', entityType: 'AccountingBatch' },
  async ({ input, user }) => {
    const result = await finalizeAccountingBatch(user, input);
    refresh(result.id);
    return result;
  },
);

export const reverseAccountingBatchAction = guardedAction(
  { permissions: ['accounting_batches.revert'], schema: reverseAccountingBatchSchema, module: 'accounting_batches', action: 'REVERSE', entityType: 'AccountingBatch' },
  async ({ input, user }) => {
    const result = await reverseAccountingBatch(user, input);
    refresh(result.id);
    return result;
  },
);

export const deleteAccountingBatchAction = guardedAction(
  { permissions: ['accounting_batches.delete'], schema: deleteAccountingBatchSchema, module: 'accounting_batches', action: 'DELETE', entityType: 'AccountingBatch' },
  async ({ input, user }) => {
    const result = await deleteAccountingBatch(user, input);
    refresh();
    return result;
  },
);
