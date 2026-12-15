'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import { requirePermission } from '@/lib/auth/session';
import { ok, toActionResult, type ActionResult } from '@/lib/errors';
import {
  addOrderToPaymentSchema,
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
  addOrderToPayment,
  allocateDeduction,
  importCourierPayment,
  matchableOrders,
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

export const addOrderToPaymentAction = guardedAction(
  { permissions: ['payments.match'], schema: addOrderToPaymentSchema, module: 'payments', action: 'ADD_ORDER', entityType: 'Order' },
  async ({ input, user }) => {
    const result = await addOrderToPayment(user, input);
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
): Promise<ActionResult<{
  orders: Array<{
    id: string;
    code: string;
    customerName: string;
    customerPhone: string | null;
    customerCollectable: string;
    amountPaid: string;
    matchedAmount: string;
    openAmount: string;
    courierStatus: string;
    settlementStatus: string;
    consignmentId: string | null;
    activePaymentId: string | null;
    activePaymentRef: string | null;
    activeAssociationId: string | null;
  }>;
}>> {
  try {
    await requirePermission('payments.view', 'orders.view');
    const payload = (input ?? {}) as { q?: unknown; includeAssociated?: unknown };
    const q = typeof payload.q === 'string' ? payload.q.trim().slice(0, 60) : '';
    const includeAssociated = payload.includeAssociated === true;
    const orders = await matchableOrders(q || undefined, 25, includeAssociated);
    return ok({
      orders: orders.map((order) => ({
        id: order.id,
        code: order.code,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        customerCollectable: order.customerCollectable.toFixed(2),
        amountPaid: order.amountPaid?.toFixed(2) ?? '0.00',
        matchedAmount: order.matchedAmount.toFixed(2),
        openAmount: order.openAmount.toFixed(2),
        courierStatus: order.courierStatus,
        settlementStatus: order.settlementStatus,
        consignmentId: order.consignment?.consignmentId ?? null,
        activePaymentId: order.activePaymentId,
        activePaymentRef: order.activePaymentRef,
        activeAssociationId: order.activeAssociationId,
      })),
    });
  } catch (error) {
    return toActionResult(error);
  }
}
