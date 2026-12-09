'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import { requirePermission } from '@/lib/auth/session';
import { ok, toActionResult, type ActionResult } from '@/lib/errors';
import {
  allocateDeductionSchema,
  allocatePaymentSchema,
  importPaymentSchema,
  matchOrderSchema,
  recordCourierPaymentSchema,
  syncPaymentsSchema,
  unallocatePaymentSchema,
  verifyPaymentSchema,
} from '@/features/payments/schemas';
import {
  allocateDeduction,
  allocatePayment,
  importCourierPayment,
  matchOrderToPayment,
  matchableOrders,
  recordCourierPayment,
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

export const matchOrderToPaymentAction = guardedAction(
  { permissions: ['payments.match'], schema: matchOrderSchema, module: 'payments', action: 'MATCH_ORDER', entityType: 'Order' },
  async ({ input, user }) => {
    const result = await matchOrderToPayment(user, input);
    refresh(input.paymentId);
    revalidatePath(`/orders/${input.orderId}`);
    return result;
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

/**
 * Order search for the Match Orders dialog (spec 12.5). Search covers order
 * number, phone and consignment id — the three things written on a courier's
 * statement or visible to staff taking a call.
 */
export async function searchOrdersForPaymentAction(
  input: unknown,
): Promise<ActionResult<{ orders: Array<{ id: string; code: string; customerName: string; customerPhone: string | null; customerCollectable: string; settlementStatus: string }> }>> {
  try {
    await requirePermission('payments.view', 'orders.view');
    const payload = (input ?? {}) as { q?: unknown };
    const q = typeof payload.q === 'string' ? payload.q.trim().slice(0, 60) : '';
    const orders = await matchableOrders(q || undefined, 25);
    return ok({
      orders: orders.map((order) => ({
        id: order.id,
        code: order.code,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        customerCollectable: order.customerCollectable.toFixed(2),
        settlementStatus: order.settlementStatus,
      })),
    });
  } catch (error) {
    return toActionResult(error);
  }
}
