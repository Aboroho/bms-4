'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import {
  allocateDeductionSchema,
  importPaymentSchema,
  recordCourierPaymentSchema,
  resyncPaymentSchema,
  syncPaymentsSchema,
  unallocatePaymentSchema,
  updatePaymentTotalsSchema,
  verifyPaymentSchema,
} from '@/features/payments/schemas';
import {
  allocateDeduction,
  importCourierPayment,
  recordCourierPayment,
  resyncCourierPayment,
  syncCourierPayments,
  unallocatePayment,
  updateCourierPaymentTotals,
  verifyCourierPayment,
} from '@/features/payments/service';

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

export const unallocatePaymentAction = guardedAction(
  { permissions: ['payments.match'], schema: unallocatePaymentSchema, module: 'payments', action: 'REMOVE_ORDER', entityType: 'OrderPaymentAssociation' },
  async ({ input, user }) => {
    const result = await unallocatePayment(user, input);
    refresh(result.paymentId);
    revalidatePath(`/orders/${result.orderId}`);
    return result;
  },
);

export const syncCourierPaymentsAction = guardedAction(
  { permissions: ['payments.sync'], schema: syncPaymentsSchema, module: 'payments', action: 'SYNC', entityType: 'CourierPayment' },
  async ({ input, user }) => {
    const result = await syncCourierPayments(user, input.provider);
    refresh();
    return result;
  },
);

export const importCourierPaymentAction = guardedAction(
  { permissions: ['payments.create'], schema: importPaymentSchema, module: 'payments', action: 'IMPORT', entityType: 'CourierPayment' },
  async ({ input, user }) => {
    const result = await importCourierPayment(user, input);
    refresh(result.id);
    return result;
  },
);

export const verifyCourierPaymentAction = guardedAction(
  { permissions: ['payments.create'], schema: verifyPaymentSchema, module: 'payments', action: 'VERIFY', entityType: 'CourierPayment' },
  async ({ input, user }) => {
    const result = await verifyCourierPayment(user, input.paymentId);
    refresh(input.paymentId);
    return result;
  },
);

export const resyncCourierPaymentAction = guardedAction(
  { permissions: ['payments.sync'], schema: resyncPaymentSchema, module: 'payments', action: 'RESYNC', entityType: 'CourierPayment' },
  async ({ input, user }) => {
    const result = await resyncCourierPayment(user, input.paymentId);
    refresh(input.paymentId);
    return result;
  },
);

export const updateCourierPaymentTotalsAction = guardedAction(
  { permissions: ['payments.create'], schema: updatePaymentTotalsSchema, module: 'payments', action: 'OVERRIDE_TOTALS', entityType: 'CourierPayment' },
  async ({ input, user }) => {
    await updateCourierPaymentTotals(user, input);
    refresh(input.paymentId);
    return { paymentId: input.paymentId };
  },
);

export const allocateDeductionAction = guardedAction(
  { permissions: ['payments.match'], schema: allocateDeductionSchema, module: 'payments', action: 'ALLOCATE_DEDUCTION', entityType: 'Order' },
  async ({ input, user }) => {
    await allocateDeduction(user, input);
    refresh(input.paymentId);
    revalidatePath(`/orders/${input.orderId}`);
    return { paymentId: input.paymentId };
  },
);
