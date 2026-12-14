'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import { requireStoreAccess } from '@/lib/auth/session';
import {
  createOrderSchema,
  deleteOrderSchema,
  orderActionSchema,
  recordPaymentSchema,
  transitionLinesSchema,
  updateOrderSchema,
} from '@/features/orders/schemas';
import {
  createOrder,
  deleteCancelledOrder,
  orderStoreFor,
  recordAmountPaid,
  runOrderAction,
  updateOrder,
} from '@/features/orders/order-service';
import { actorFromUser, transitionOrderLines } from '@/features/orders/transition-service';

/*
 * Order actions.
 *
 * There is deliberately no "set order status" action: the order's status is
 * derived from its lines by the transition service and is never written by a
 * caller. Each action below either creates/edits an order or asks the
 * transition service to move lines, which is the only code that touches stock.
 */

export const createOrderAction = guardedAction(
  { permissions: ['orders.create'], schema: createOrderSchema, module: 'orders', action: 'CREATE', entityType: 'Order' },
  async ({ input, user }) => {
    await requireStoreAccess(input.storeId, user);
    const result = await createOrder(user, input);
    revalidatePath('/orders');
    revalidatePath('/inventory');
    return result;
  },
);

export const updateOrderAction = guardedAction(
  { permissions: ['orders.edit'], schema: updateOrderSchema, module: 'orders', action: 'UPDATE', entityType: 'Order' },
  async ({ input, user }) => {
    const storeId = await orderStoreFor(input.orderId);
    await requireStoreAccess(storeId.id, user);
    await updateOrder(user, input);
    revalidatePath('/orders');
    revalidatePath(`/orders/${input.orderId}`);
    revalidatePath('/inventory');
    return { id: input.orderId };
  },
);

/**
 * Whole-order actions (confirm, hold, cancel, reopen, dispatch).
 *
 * The service decides which lines move; a line already in a status the action
 * does not touch is left alone, and the order status is re-derived afterwards.
 */
export const orderActionAction = guardedAction(
  { permissions: [], schema: orderActionSchema, module: 'orders', action: 'STATUS', entityType: 'Order' },
  async ({ input, user }) => {
    const storeId = await orderStoreFor(input.orderId);
    await requireStoreAccess(storeId.id, user);
    const result = await runOrderAction(user, {
      orderId: input.orderId,
      action: input.action,
      reason: input.reason || null,
      acknowledgeCourierBooking: input.acknowledgeCourierBooking,
    });
    revalidatePath('/orders');
    revalidatePath(`/orders/${input.orderId}`);
    revalidatePath('/returns');
    revalidatePath('/inventory');
    return result;
  },
);

/**
 * Per-line status changes, including the Return & Delivery workflow.
 *
 * A transition may split a line (moving part of its quantity), which is how
 * partial returns and exchanges are represented: the original line keeps the
 * quantity that stayed, and a new line carries the rest.
 */
export const transitionLinesAction = guardedAction(
  { permissions: [], schema: transitionLinesSchema, module: 'orders', action: 'LINE_STATUS', entityType: 'Order' },
  async ({ input, user }) => {
    const storeId = await orderStoreFor(input.orderId);
    await requireStoreAccess(storeId.id, user);
    const actor = actorFromUser(user);
    const result = await transitionOrderLines(
      actor,
      input.transitions.map((transition) => ({
        orderLineId: transition.orderLineId,
        to: transition.to,
        quantity: transition.quantity,
        reason: transition.reason || null,
        note: transition.note || null,
        override: transition.override,
      })),
    );
    revalidatePath('/orders');
    revalidatePath(`/orders/${input.orderId}`);
    revalidatePath('/returns');
    revalidatePath('/inventory');
    revalidatePath('/courier');
    return { orderStatus: result.orderStatus, applied: result.applied.length };
  },
);

export const recordPaymentAction = guardedAction(
  { permissions: ['orders.edit'], schema: recordPaymentSchema, module: 'orders', action: 'PAYMENT', entityType: 'Order' },
  async ({ input, user }) => {
    const storeId = await orderStoreFor(input.orderId);
    await requireStoreAccess(storeId.id, user);
    await recordAmountPaid(user, { orderId: input.orderId, amountPaid: input.amountPaid, note: input.note || null });
    revalidatePath('/orders');
    revalidatePath(`/orders/${input.orderId}`);
    return { id: input.orderId };
  },
);

export const deleteOrderAction = guardedAction(
  { permissions: ['orders.delete'], schema: deleteOrderSchema, module: 'orders', action: 'DELETE', entityType: 'Order' },
  async ({ input, user }) => {
    const storeId = await orderStoreFor(input.orderId);
    await requireStoreAccess(storeId.id, user);
    await deleteCancelledOrder(user, input.orderId);
    revalidatePath('/orders');
    return { id: input.orderId };
  },
);
