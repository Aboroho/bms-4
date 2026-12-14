'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import {
  bookConsignmentSchema,
  cancelConsignmentSchema,
  courierAccountSchema,
  manualTrackingSchema,
  syncCourierSchema,
} from '@/features/courier/schemas';
import {
  bookOrderWithCourier,
  cancelCourierBooking,
  markOrderDispatched,
  refreshCourierStatus,
  saveCourierAccount,
} from '@/features/courier/courier-service';
import { z } from 'zod';

const refreshOrder = (orderId: string) => {
  revalidatePath('/orders');
  revalidatePath(`/orders/${orderId}`);
  revalidatePath('/settings/courier');
  revalidatePath('/overview');
};

export const saveCourierAccountAction = guardedAction(
  { permissions: ['courier.settings.manage'], schema: courierAccountSchema, module: 'settings', action: 'COURIER_ACCOUNT', entityType: 'CourierAccount' },
  async ({ input, user }) => {
    const result = await saveCourierAccount(user, {
      apiKey: input.apiKey,
      secretKey: input.secretKey,
      baseUrl: input.baseUrl,
      webhookSecret: input.webhookSecret,
      isActive: input.isActive,
    });
    revalidatePath('/settings/courier');
    return result;
  },
);

const providerInput = z.object({ provider: z.enum(['steadfast', 'demo', 'manual']) });

/**
 * Removing a provider's credentials.
 *
 * The row is deactivated rather than deleted: existing bookings reference it,
 * and history must keep pointing at the account that made them.
 */
export const clearCourierAccountAction = guardedAction(
  { permissions: ['courier.settings.manage'], schema: providerInput, module: 'settings', action: 'COURIER_ACCOUNT_CLEAR', entityType: 'CourierAccount' },
  async ({ input, user }) => {
    await saveCourierAccount(user, { apiKey: null, secretKey: null, webhookSecret: null, isActive: false });
    revalidatePath('/settings/courier');
    return { id: input.provider };
  },
);

/**
 * Books the order with Steadfast.
 *
 * The recipient, phone, address and COD are read from the order itself, so a
 * booking can never be made for different goods than the customer ordered. A
 * successful booking is the *only* way a line reaches READY_TO_DISPATCH.
 */
export const bookConsignmentAction = guardedAction(
  { permissions: ['orders.courier.book'], schema: bookConsignmentSchema, module: 'orders', action: 'BOOK_COURIER', entityType: 'Order' },
  async ({ input, user }) => {
    const result = await bookOrderWithCourier(user, { orderId: input.orderId, note: input.note ?? null });
    refreshOrder(input.orderId);
    return result;
  },
);

/** Records a tracking code obtained outside the app, without touching status. */
export const recordManualConsignmentAction = guardedAction(
  { permissions: ['orders.courier.book'], schema: manualTrackingSchema, module: 'orders', action: 'MANUAL_CONSIGNMENT', entityType: 'Order' },
  async ({ input, user }) => {
    const result = await bookOrderWithCourier(user, {
      orderId: input.orderId,
      note: input.note ?? input.reason,
      trackingCode: input.trackingCode,
    });
    refreshOrder(input.orderId);
    return result;
  },
);

export const cancelConsignmentAction = guardedAction(
  { permissions: ['orders.courier.cancel'], schema: cancelConsignmentSchema, module: 'orders', action: 'CANCEL_COURIER', entityType: 'Order' },
  async ({ input, user }) => {
    // Cancel the newest active booking for this order.
    const { prisma } = await import('@/lib/db');
    const booking = await prisma.courierBooking.findFirst({
      where: { orderId: input.orderId, cancelledAt: null },
      orderBy: { submittedAt: 'desc' },
      select: { id: true },
    });
    if (!booking) throw new Error('This order has no active courier booking.');
    await cancelCourierBooking(user, { orderId: input.orderId, bookingId: booking.id, reason: input.reason });
    refreshOrder(input.orderId);
    return { id: booking.id };
  },
);

/** Asks the courier for the parcel's current status. Never changes order status. */
export const syncCourierStatusAction = guardedAction(
  { permissions: ['orders.courier.view'], schema: syncCourierSchema, module: 'orders', action: 'COURIER_SYNC', entityType: 'Order' },
  async ({ input, user }) => {
    const result = await refreshCourierStatus(user, { orderId: input.orderId });
    refreshOrder(input.orderId);
    return result;
  },
);

/** Hands the parcel over: READY_TO_DISPATCH lines become DISPATCHED. */
export const markDispatchedAction = guardedAction(
  { permissions: ['orders.status.dispatch'], schema: syncCourierSchema, module: 'orders', action: 'DISPATCH', entityType: 'Order' },
  async ({ input, user }) => {
    await markOrderDispatched(user, { orderId: input.orderId });
    refreshOrder(input.orderId);
    return { id: input.orderId };
  },
);
