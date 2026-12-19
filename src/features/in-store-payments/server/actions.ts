'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import { addInStorePaymentOrdersSchema, createInStorePaymentSchema, removeInStorePaymentOrdersSchema } from '@/features/in-store-payments/schemas/in-store-payments.schema';
import { addOrdersToInStorePayment, createInStorePayment, removeOrdersFromInStorePayment } from '@/features/in-store-payments/application/commands';

function refresh(paymentId?: string) {
  revalidatePath('/in-store-payments');
  revalidatePath('/accounting-batches');
  revalidatePath('/orders');
  if (paymentId) revalidatePath(`/in-store-payments/${paymentId}`);
}

export const createInStorePaymentAction = guardedAction(
  { permissions: ['payments.in_store.create'], schema: createInStorePaymentSchema, module: 'in_store_payments', action: 'CREATE', entityType: 'InStorePayment' },
  async ({ input, user }) => {
    const payment = await createInStorePayment(user, input);
    refresh(payment.id);
    return payment;
  },
);

export const addInStorePaymentOrdersAction = guardedAction(
  { permissions: ['payments.in_store.manage'], schema: addInStorePaymentOrdersSchema, module: 'in_store_payments', action: 'ASSOCIATE_ORDERS', entityType: 'InStorePayment' },
  async ({ input, user }) => {
    const result = await addOrdersToInStorePayment(user, input);
    refresh(result.paymentId);
    return result;
  },
);

export const removeInStorePaymentOrdersAction = guardedAction(
  { permissions: ['payments.in_store.manage'], schema: removeInStorePaymentOrdersSchema, module: 'in_store_payments', action: 'REMOVE_ORDERS', entityType: 'InStorePayment' },
  async ({ input, user }) => {
    const result = await removeOrdersFromInStorePayment(user, input);
    refresh(result.paymentId);
    return result;
  },
);
