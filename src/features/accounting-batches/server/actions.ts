'use server';

import { revalidatePath } from 'next/cache';
import { resourceStoreAction, storeAction } from '@/lib/action-guard';
import { prisma } from '@/lib/db';

import {
  accountingBatchIdSchema,
  createAccountingBatchSchema,
  deleteAccountingBatchSchema,
  reverseAccountingBatchSchema,
} from '@/features/accounting-batches/schemas/accounting-batches.schema';
import {
  createAccountingBatch,
  deleteAccountingBatch,
  finalizeAccountingBatch,
  reopenAccountingBatch,
} from '@/features/accounting-batches/application/commands';

/** The store that owns the accounting batch addressed by the payload. */
async function accountingBatchStoreFromInput(input: { batchId?: unknown }): Promise<string | null> {
  if (typeof input?.batchId !== 'string' || !input.batchId) return null;
  const batch = await prisma.accountingBatch.findUnique({ where: { id: input.batchId }, select: { storeId: true } });
  return batch?.storeId ?? null;
}

function refresh(batchId?: string) {
  revalidatePath('/accounting-batches');
  revalidatePath('/payment-batches');
  revalidatePath('/expenses');
  revalidatePath('/orders');
  revalidatePath('/reports');
  if (batchId) revalidatePath(`/accounting-batches/${batchId}`);
}

export const createAccountingBatchAction = storeAction({ permissions: ['accounting_batches.create'], schema: createAccountingBatchSchema, module: 'accounting_batches', action: 'CREATE', entityType: 'AccountingBatch', targetStoreFromInput: (input) => input.storeId },
  async ({ input, user }) => {
    const result = await createAccountingBatch(user, input);
    refresh(result.id);
    return result;
  },
);

export const finalizeAccountingBatchAction = resourceStoreAction({ permissions: ['accounting_batches.finalize'], schema: accountingBatchIdSchema, module: 'accounting_batches', action: 'FINALIZE', entityType: 'AccountingBatch', resourceStoreFromInput: accountingBatchStoreFromInput },
  async ({ input, user }) => {
    const result = await finalizeAccountingBatch(user, input);
    refresh(result.id);
    return result;
  },
);

export const reopenAccountingBatchAction = resourceStoreAction({ permissions: ['accounting_batches.revert'], schema: reverseAccountingBatchSchema, module: 'accounting_batches', action: 'REOPEN', entityType: 'AccountingBatch', resourceStoreFromInput: accountingBatchStoreFromInput },
  async ({ input, user }) => {
    const result = await reopenAccountingBatch(user, input);
    refresh(result.id);
    return result;
  },
);

export const deleteAccountingBatchAction = resourceStoreAction({ permissions: ['accounting_batches.delete'], schema: deleteAccountingBatchSchema, module: 'accounting_batches', action: 'DELETE', entityType: 'AccountingBatch', resourceStoreFromInput: accountingBatchStoreFromInput },
  async ({ input, user }) => {
    const result = await deleteAccountingBatch(user, input);
    refresh();
    return result;
  },
);
