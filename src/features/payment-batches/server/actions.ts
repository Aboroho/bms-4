'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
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
import {
  addOrdersToPaymentBatch,
  createPaymentBatch,
  deletePaymentBatch,
  removeOrderFromPaymentBatch,
  renamePaymentBatch,
  resyncPaymentBatch,
} from '@/features/payment-batches/application/commands';

/**
 * Read action used by the create dialog: it loads the order candidates of one
 * store together with the exact reason each ineligible order is ineligible.
 */
export const listPaymentBatchCandidatesAction = guardedAction(
  { permissions: ['payments.batches.view'], schema: z.object({ storeId: z.string().trim().min(1) }), module: 'payment_batches', action: 'VIEW_CANDIDATES', entityType: 'PaymentBatch' },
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

export const createPaymentBatchAction = guardedAction(
  { permissions: ['payments.batches.create'], schema: createPaymentBatchSchema, module: 'payment_batches', action: 'CREATE', entityType: 'PaymentBatch' },
  async ({ input, user }) => {
    const result = await createPaymentBatch(user, input);
    refresh(result.id);
    return result;
  },
);

export const resyncPaymentBatchAction = guardedAction(
  { permissions: ['payments.batches.manage'], schema: resyncPaymentBatchSchema, module: 'payment_batches', action: 'RESYNC', entityType: 'PaymentBatch' },
  async ({ input, user }) => {
    const result = await resyncPaymentBatch(user, input);
    refresh(result.id);
    return result;
  },
);

export const addPaymentBatchOrdersAction = guardedAction(
  { permissions: ['payments.batches.manage'], schema: addPaymentBatchOrdersSchema, module: 'payment_batches', action: 'ADD_ORDERS', entityType: 'PaymentBatch' },
  async ({ input, user }) => {
    const result = await addOrdersToPaymentBatch(user, input);
    refresh(result.id);
    return result;
  },
);

export const removePaymentBatchOrderAction = guardedAction(
  { permissions: ['payments.batches.manage'], schema: removePaymentBatchOrderSchema, module: 'payment_batches', action: 'REMOVE_ORDER', entityType: 'PaymentBatch' },
  async ({ input, user }) => {
    const result = await removeOrderFromPaymentBatch(user, input);
    refresh(result.id);
    return result;
  },
);

export const renamePaymentBatchAction = guardedAction(
  { permissions: ['payments.batches.manage'], schema: renamePaymentBatchSchema, module: 'payment_batches', action: 'RENAME', entityType: 'PaymentBatch' },
  async ({ input, user }) => {
    const result = await renamePaymentBatch(user, input);
    refresh(result.id);
    return result;
  },
);

export const deletePaymentBatchAction = guardedAction(
  { permissions: ['payments.batches.manage'], schema: deletePaymentBatchSchema, module: 'payment_batches', action: 'DELETE', entityType: 'PaymentBatch' },
  async ({ input, user }) => {
    const result = await deletePaymentBatch(user, input);
    refresh();
    return result;
  },
);
