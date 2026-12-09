'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import { allocatePaymentSchema, recordCourierPaymentSchema, unallocatePaymentSchema } from '@/features/payments/schemas';
import { allocatePayment, recordCourierPayment, unallocatePayment } from '@/features/payments/service';

const refresh = (paymentId?: string) => {
  revalidatePath('/payments');
  revalidatePath('/orders');
  if (paymentId) {
    revalidatePath(`/payments/${paymentId}`);
  }
};

export const recordCourierPaymentAction = guardedAction(
  { permissions: ['payments.create'], schema: recordCourierPaymentSchema, module: 'payments', action: 'CREATE', entityType: 'CourierPayment' },
  async ({ input, user }) => {
    const result = await recordCourierPayment(user, input);
    refresh(result.id);
    return result;
  },
);

export const allocatePaymentAction = guardedAction(
  { permissions: ['payments.match'], schema: allocatePaymentSchema, module: 'payments', action: 'MATCH', entityType: 'Order' },
  async ({ input, user }) => {
    await allocatePayment(user, input);
    refresh(input.paymentId);
    revalidatePath(`/orders/${input.orderId}`);
    return { paymentId: input.paymentId };
  },
);

export const unallocatePaymentAction = guardedAction(
  { permissions: ['payments.match'], schema: unallocatePaymentSchema, module: 'payments', action: 'UNMATCH', entityType: 'OrderPaymentAssociation' },
  async ({ input, user }) => {
    await unallocatePayment(user, input);
    refresh();
    return { id: input.associationId };
  },
);
