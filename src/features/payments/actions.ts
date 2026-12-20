'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import {
  importPaymentSchema,
  recordCourierPaymentSchema,
  resyncPaymentSchema,
  setPaymentOrderIncludedSchema,
  updateOrderCourierDeliveryChargeSchema,
  syncPaymentsSchema,
  unallocatePaymentSchema,
  verifyPaymentSchema,
} from '@/features/payments/schemas';
import {
  importCourierPayment,
  recordCourierPayment,
  resyncCourierPayment,
  setPaymentOrderIncluded,
  updateOrderCourierDeliveryCharge,
  syncCourierPayments,
  unallocatePayment,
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

export const setPaymentOrderIncludedAction = guardedAction(
  { permissions: ['payments.match'], schema: setPaymentOrderIncludedSchema, module: 'payments', action: 'SET_ORDER_INCLUSION', entityType: 'OrderPaymentAssociation' },
  async ({ input, user }) => {
    const result = await setPaymentOrderIncluded(user, input);
    refresh(result.paymentId);
    revalidatePath(`/orders/${result.orderId}`);
    return result;
  },
);

export const updateOrderCourierDeliveryChargeAction = guardedAction(
  { permissions: ['payments.match'], schema: updateOrderCourierDeliveryChargeSchema, module: 'payments', action: 'UPDATE_ORDER_DELIVERY_CHARGE', entityType: 'Order' },
  async ({ input, user }) => {
    const result = await updateOrderCourierDeliveryCharge(user, input);
    revalidatePath(`/orders/${result.orderId}`);
    revalidatePath('/orders');
    revalidatePath('/payments');
    if (result.paymentId) revalidatePath(`/payments/${result.paymentId}`);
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
