'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import { requireStoreAccess } from '@/lib/auth/session';
import {
  cancelOrderSchema,
  changeOrderStatusSchema,
  createOrderSchema,
  lineStatusSchema,
  recordCollectedSchema,
  updateOrderSchema,
} from '@/features/orders/schemas';
import {
  assertOrderEditable,
  changeInternalStatus,
  createOrder,
  recordCollectedAmount,
  setLineStatus,
  updateOrder,
} from '@/features/orders/service';
import { z } from 'zod';

export const createOrderAction = guardedAction(
  { permissions: ['orders.create'], schema: createOrderSchema, module: 'orders', action: 'CREATE', entityType: 'Order' },
  async ({ input, user }) => {
    await requireStoreAccess(input.storeId, user);
    const result = await createOrder(user, input);
    revalidatePath('/orders');
    revalidatePath('/overview');
    revalidatePath('/inventory');
    return result;
  },
);

export const updateOrderAction = guardedAction(
  { permissions: ['orders.edit'], schema: updateOrderSchema, module: 'orders', action: 'UPDATE', entityType: 'Order' },
  async ({ input, user }) => {
    // Spec 7.7: editing is its own permission, granted separately from taking
    // orders. Staff may correct an order up to "ready to dispatch"; anything
    // later (dispatched, delivered, returns, cancelled) additionally needs
    // orders.edit_after_dispatch because stock or money has already moved.
    const staffMayEdit = user.permissions.has('orders.edit');
    const canEditAfterDispatch = user.isAdministrator || user.permissions.has('orders.edit_after_dispatch');
    await assertOrderEditable(user.isAdministrator, staffMayEdit, input.orderId);
    await updateOrder(canEditAfterDispatch, user, input);
    revalidatePath('/orders');
    revalidatePath(`/orders/${input.orderId}`);
    revalidatePath('/inventory');
    return { id: input.orderId };
  },
);

export const changeOrderStatusAction = guardedAction(
  { permissions: ['orders.confirm', 'orders.dispatch', 'orders.hold', 'orders.cancel'], schema: changeOrderStatusSchema, module: 'orders', action: 'STATUS', entityType: 'Order' },
  async ({ input, user }) => {
    const canOverride = user.isAdministrator || user.permissions.has('orders.status_override');
    const result = await changeInternalStatus(user, {
      orderId: input.orderId,
      status: input.status,
      reason: input.reason,
      override: input.override && canOverride,
      allowStockOverride: user.isAdministrator || user.permissions.has('orders.stock_override'),
    });
    revalidatePath('/orders');
    revalidatePath(`/orders/${input.orderId}`);
    revalidatePath('/overview');
    revalidatePath('/inventory');
    return result;
  },
);

export const cancelOrderAction = guardedAction(
  { permissions: ['orders.cancel'], schema: cancelOrderSchema, module: 'orders', action: 'CANCEL', entityType: 'Order' },
  async ({ input, user }) => {
    await changeInternalStatus(user, { orderId: input.orderId, status: 'CANCELLED', reason: input.reason });
    revalidatePath('/orders');
    revalidatePath(`/orders/${input.orderId}`);
    revalidatePath('/overview');
    revalidatePath('/inventory');
    return { id: input.orderId };
  },
);

export const setLineStatusAction = guardedAction(
  { permissions: ['orders.line_status'], schema: lineStatusSchema, module: 'orders', action: 'LINE_STATUS', entityType: 'OrderLine' },
  async ({ input, user }) => {
    await setLineStatus(user, input);
    revalidatePath(`/orders/${input.orderId}`);
    return { id: input.lineId };
  },
);

export const recordCollectedAction = guardedAction(
  { permissions: ['payments.match', 'orders.edit'], schema: recordCollectedSchema, module: 'orders', action: 'COLLECTED', entityType: 'Order' },
  async ({ input, user }) => {
    await recordCollectedAmount(user, input.orderId, input.collectedAmount, input.note);
    revalidatePath(`/orders/${input.orderId}`);
    return { id: input.orderId };
  },
);

const idInput = z.object({ orderId: z.string().min(1) });

/** Fetches an order's current server version so forms can detect conflicts. */
export async function refreshOrderVersionAction(rawInput: unknown) {
  try {
    return await guardedAction(
      { permissions: ['orders.view'], schema: idInput, module: 'orders', action: 'VERSION', entityType: 'Order' },
      async ({ input }) => {
        const { prisma } = await import('@/lib/db');
        const order = await prisma.order.findUnique({ where: { id: input.orderId }, select: { version: true } });
        return { version: order?.version ?? 0 };
      },
    )(rawInput);
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : 'Failed' };
  }
}
