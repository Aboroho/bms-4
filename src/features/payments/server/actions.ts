'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import {
  addDeliveryChargeSchema,
  importPaymentSchema,
  removePaymentOrderSchema,
  recordCourierPaymentSchema,
  resyncPaymentSchema,
  setPaymentOrderIncludedSchema,
  syncPaymentsSchema,
  unallocatePaymentSchema,
  verifyPaymentSchema,
} from '@/features/payments/schemas/payments.schema';
import { importCourierPayment, resyncCourierPayment, syncCourierPayments, verifyCourierPayment } from '@/features/payments/application/commands/payment-sync';
import { recordCourierPayment, setPaymentOrderIncluded, unallocatePayment } from '@/features/payments/application/commands/payment-allocation';
import { addCourierDeliveryCharge, removePaymentOrderMatch } from '@/features/payments/application/commands/payment-charges';

const refresh = (paymentId?: string) => {
  revalidatePath('/courier-payment');
  revalidatePath('/orders');
  if (paymentId) {
    revalidatePath(`/courier-payment/${paymentId}`);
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

export const addDeliveryChargeAction = guardedAction(
  { permissions: ['payments.match'], schema: addDeliveryChargeSchema, module: 'payments', action: 'ADD_DELIVERY_CHARGE', entityType: 'OrderCharge' },
  async ({ input, user }) => {
    const result = await addCourierDeliveryCharge(user, input);
    refresh(result.paymentId);
    revalidatePath(`/orders/${result.orderId}`);
    return result;
  },
);

export const removePaymentOrderAction = guardedAction(
  { permissions: ['payments.match'], schema: removePaymentOrderSchema, module: 'payments', action: 'REMOVE_ORDER', entityType: 'OrderPaymentAssociation' },
  async ({ input, user }) => {
    const result = await removePaymentOrderMatch(user, input);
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
