'use server';

import { revalidatePath } from 'next/cache';

import {
  addPaymentBatchOrdersSchema,
  createPaymentBatchSchema,
  deletePaymentBatchSchema,
  removePaymentBatchOrderSchema,
  renamePaymentBatchSchema,
  resyncPaymentBatchSchema,
} from '@/features/payment-batches/schemas/payment-batches.schema';
import { z } from 'zod';
import { listEligiblePaymentBatchOrders } from '@/features/payment-batches/application/queries';
import { resourceStoreAction, storeAction } from '@/lib/action-guard';
import { prisma } from '@/lib/db';
import {
  addOrdersToPaymentBatch,
  createPaymentBatch,
  deletePaymentBatch,
  removeOrderFromPaymentBatch,
  renamePaymentBatch,
  resyncPaymentBatch,
} from '@/features/payment-batches/application/commands';

/** The store that owns the payment batch addressed by the payload. */
async function paymentBatchStoreFromInput(input: { paymentBatchId?: unknown }): Promise<string | null> {
  if (typeof input?.paymentBatchId !== 'string' || !input.paymentBatchId) return null;
  const batch = await prisma.paymentBatch.findUnique({ where: { id: input.paymentBatchId }, select: { storeId: true } });
  return batch?.storeId ?? null;
}

/**
 * Read action used by the create dialog: it loads the order candidates of one
 * store together with the exact reason each ineligible order is ineligible.
 */
export const listPaymentBatchCandidatesAction = storeAction({ permissions: ['payments.batches.view'], schema: z.object({ storeId: z.string().trim().min(1) }), module: 'payment_batches', action: 'VIEW_CANDIDATES', entityType: 'PaymentBatch', targetStoreFromInput: (input) => input.storeId },
  async ({ input, user }) => listEligiblePaymentBatchOrders(user, input.storeId),
);

function refresh(paymentBatchId?: string) {
  revalidatePath('/payment-batches');
  revalidatePath('/accounting-batches');
  revalidatePath('/courier-payment');
  revalidatePath('/orders');
  revalidatePath('/reports');
  if (paymentBatchId) revalidatePath(`/payment-batches/${paymentBatchId}`);
}

export const createPaymentBatchAction = storeAction({ permissions: ['payments.batches.create'], schema: createPaymentBatchSchema, module: 'payment_batches', action: 'CREATE', entityType: 'PaymentBatch', targetStoreFromInput: (input) => input.storeId },
  async ({ input, user }) => {
    const result = await createPaymentBatch(user, input);
    refresh(result.id);
    return result;
  },
);

export const resyncPaymentBatchAction = resourceStoreAction({ permissions: ['payments.batches.manage'], schema: resyncPaymentBatchSchema, module: 'payment_batches', action: 'RESYNC', entityType: 'PaymentBatch', resourceStoreFromInput: paymentBatchStoreFromInput },
  async ({ input, user }) => {
    const result = await resyncPaymentBatch(user, input);
    refresh(result.id);
    return result;
  },
);

export const addPaymentBatchOrdersAction = resourceStoreAction({ permissions: ['payments.batches.manage'], schema: addPaymentBatchOrdersSchema, module: 'payment_batches', action: 'ADD_ORDERS', entityType: 'PaymentBatch', resourceStoreFromInput: paymentBatchStoreFromInput },
  async ({ input, user }) => {
    const result = await addOrdersToPaymentBatch(user, input);
    refresh(result.id);
    return result;
  },
);

export const removePaymentBatchOrderAction = resourceStoreAction({ permissions: ['payments.batches.manage'], schema: removePaymentBatchOrderSchema, module: 'payment_batches', action: 'REMOVE_ORDER', entityType: 'PaymentBatch', resourceStoreFromInput: paymentBatchStoreFromInput },
  async ({ input, user }) => {
    const result = await removeOrderFromPaymentBatch(user, input);
    refresh(result.id);
    return result;
  },
);

export const renamePaymentBatchAction = resourceStoreAction({ permissions: ['payments.batches.manage'], schema: renamePaymentBatchSchema, module: 'payment_batches', action: 'RENAME', entityType: 'PaymentBatch', resourceStoreFromInput: paymentBatchStoreFromInput },
  async ({ input, user }) => {
    const result = await renamePaymentBatch(user, input);
    refresh(result.id);
    return result;
  },
);

export const deletePaymentBatchAction = resourceStoreAction({ permissions: ['payments.batches.manage'], schema: deletePaymentBatchSchema, module: 'payment_batches', action: 'DELETE', entityType: 'PaymentBatch', resourceStoreFromInput: paymentBatchStoreFromInput },
  async ({ input, user }) => {
    const result = await deletePaymentBatch(user, input);
    refresh();
    return result;
  },
);
