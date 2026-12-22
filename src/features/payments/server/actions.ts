'use server';

import { revalidatePath } from 'next/cache';

import {
  addDeliveryChargeSchema,
  importPaymentSchema,
  removePaymentOrderSchema,
  recordCourierPaymentSchema,
  resyncPaymentSchema,
  setPaymentOrderIncludedSchema,
  unallocatePaymentSchema,
  verifyPaymentSchema,
} from '@/features/payments/schemas/payments.schema';
import { importCourierPayment, resyncCourierPayment, verifyCourierPayment } from '@/features/payments/application/commands/payment-sync';
import { recordCourierPayment, setPaymentOrderIncluded, unallocatePayment } from '@/features/payments/application/commands/payment-allocation';
import { addCourierDeliveryCharge, removePaymentOrderMatch } from '@/features/payments/application/commands/payment-charges';
import { storeAction } from '@/lib/action-guard';

const refresh = (paymentId?: string) => {
  revalidatePath('/courier-payment');
  revalidatePath('/orders');
  if (paymentId) {
    revalidatePath(`/courier-payment/${paymentId}`);
  }
};

export const recordCourierPaymentAction = storeAction({ permissions: ['payments.record'], schema: recordCourierPaymentSchema, module: 'payments', action: 'CREATE', entityType: 'CourierPayment' },
  async ({ input, user, storeId }) => {
    const result = await recordCourierPayment(user, input, { storeId: storeId ?? '' });
    refresh(result.id);
    return result;
  },
);

export const unallocatePaymentAction = storeAction({ permissions: ['payments.match'], schema: unallocatePaymentSchema, module: 'payments', action: 'REMOVE_ORDER', entityType: 'OrderPaymentAssociation' },
  async ({ input, user }) => {
    const result = await unallocatePayment(user, input);
    refresh(result.paymentId);
    revalidatePath(`/orders/${result.orderId}`);
    return result;
  },
);

export const setPaymentOrderIncludedAction = storeAction({ permissions: ['payments.match'], schema: setPaymentOrderIncludedSchema, module: 'payments', action: 'SET_ORDER_INCLUSION', entityType: 'OrderPaymentAssociation' },
  async ({ input, user }) => {
    const result = await setPaymentOrderIncluded(user, input);
    refresh(result.paymentId);
    revalidatePath(`/orders/${result.orderId}`);
    return result;
  },
);

export const addDeliveryChargeAction = storeAction({ permissions: ['payments.match'], schema: addDeliveryChargeSchema, module: 'payments', action: 'ADD_DELIVERY_CHARGE', entityType: 'OrderCharge' },
  async ({ input, user }) => {
    const result = await addCourierDeliveryCharge(user, input);
    refresh(result.paymentId);
    revalidatePath(`/orders/${result.orderId}`);
    return result;
  },
);

export const removePaymentOrderAction = storeAction({ permissions: ['payments.match'], schema: removePaymentOrderSchema, module: 'payments', action: 'REMOVE_ORDER', entityType: 'OrderPaymentAssociation' },
  async ({ input, user }) => {
    const result = await removePaymentOrderMatch(user, input);
    refresh(result.paymentId);
    revalidatePath(`/orders/${result.orderId}`);
    return result;
  },
);

export const importCourierPaymentAction = storeAction({ permissions: ['payments.import'], schema: importPaymentSchema, module: 'payments', action: 'IMPORT', entityType: 'CourierPayment' },
  async ({ input, user, storeId }) => {
    const result = await importCourierPayment(user, { ...input, storeId: storeId ?? '' });
    refresh(result.id);
    return result;
  },
);

export const verifyCourierPaymentAction = storeAction({ permissions: ['payments.verify'], schema: verifyPaymentSchema, module: 'payments', action: 'VERIFY', entityType: 'CourierPayment' },
  async ({ input, user }) => {
    const result = await verifyCourierPayment(user, input.paymentId);
    refresh(input.paymentId);
    return result;
  },
);

export const resyncCourierPaymentAction = storeAction({ permissions: ['payments.sync'], schema: resyncPaymentSchema, module: 'payments', action: 'RESYNC', entityType: 'CourierPayment' },
  async ({ input, user }) => {
    const result = await resyncCourierPayment(user, input.paymentId);
    refresh(input.paymentId);
    return result;
  },
);
