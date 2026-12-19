'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import { requirePermission } from '@/lib/auth/session';
import {
  bookConsignmentSchema,
  cancelConsignmentSchema,
  courierAccountSchema,
  manualTrackingSchema,
  resumeBookedOrderSchema,
  syncCourierSchema,
  testCourierConnectionSchema,
} from '@/features/courier/schemas/courier.schema';
import { bookConsignment, recordManualConsignment } from '@/features/courier/application/commands/book-consignment';
import { cancelConsignment, resumeBookedOrder } from '@/features/courier/application/commands/cancel-consignment';
import { clearCourierAccount, saveCourierAccount, testCourierConnection } from '@/features/courier/application/commands/courier-accounts';
import { simulateDemoCourierTick } from '@/features/courier/application/commands/courier-demo';
import { syncCourierStatus } from '@/features/courier/application/commands/courier-status-sync';
import { retryCourierWebhookEvent } from '@/features/courier/application/workflows/courier-webhooks';
import { z } from 'zod';

const refreshOrder = (orderId: string) => {
  revalidatePath('/orders');
  revalidatePath(`/orders/${orderId}`);
  revalidatePath('/settings/courier');
  revalidatePath('/overview');
};

export const saveCourierAccountAction = guardedAction(
  { permissions: ['settings.manage'], schema: courierAccountSchema, module: 'settings', action: 'COURIER_ACCOUNT', entityType: 'CourierAccount' },
  async ({ input, user }) => {
    await requirePermission('settings.manage');
    const result = await saveCourierAccount(user, input);
    revalidatePath('/settings/courier');
    return result;
  },
);

export const testCourierConnectionAction = guardedAction(
  { permissions: ['settings.manage'], schema: testCourierConnectionSchema, module: 'settings', action: 'COURIER_CONNECTION_TEST', entityType: 'CourierAccount' },
  async ({ input, user }) => {
    const result = await testCourierConnection(user, input.provider);
    revalidatePath('/settings/courier');
    return result;
  },
);

const providerInput = z.object({ provider: z.string().trim().min(1).max(40).regex(/^[a-z0-9_-]+$/i, 'Provider IDs use letters, digits, hyphens, or underscores.') });

export const clearCourierAccountAction = guardedAction(
  { permissions: ['settings.manage'], schema: providerInput, module: 'settings', action: 'COURIER_ACCOUNT_CLEAR', entityType: 'CourierAccount' },
  async ({ input, user }) => {
    await requirePermission('settings.manage');
    await clearCourierAccount(user, input.provider);
    revalidatePath('/settings/courier');
    return { id: input.provider };
  },
);

export const bookConsignmentAction = guardedAction(
  { permissions: ['orders.courier'], schema: bookConsignmentSchema, module: 'orders', action: 'BOOK_COURIER', entityType: 'Order' },
  async ({ input, user }) => {
    const result = await bookConsignment(user, input);
    refreshOrder(input.orderId);
    return result;
  },
);

export const recordManualConsignmentAction = guardedAction(
  { permissions: ['orders.courier'], schema: manualTrackingSchema, module: 'orders', action: 'BOOK_COURIER_MANUAL', entityType: 'Order' },
  async ({ input, user }) => {
    await recordManualConsignment(user, input);
    refreshOrder(input.orderId);
    return { id: input.orderId };
  },
);

/**
 * Resumes a paused, already-booked order (§3.2). The booking is kept; only the
 * reservation is re-established, and only when every line has stock again.
 */
export const resumeBookedOrderAction = guardedAction(
  { permissions: ['orders.book_courier'], schema: resumeBookedOrderSchema, module: 'orders', action: 'RESUME_COURIER', entityType: 'Order' },
  async ({ input, user }) => {
    const result = await resumeBookedOrder(user, input);
    refreshOrder(input.orderId);
    return { id: input.orderId, from: result.from };
  },
);

export const cancelConsignmentAction = guardedAction(
  { permissions: ['orders.courier'], schema: cancelConsignmentSchema, module: 'orders', action: 'CANCEL_COURIER', entityType: 'Order' },
  async ({ input, user }) => {
    await cancelConsignment(user, input);
    refreshOrder(input.orderId);
    return { id: input.orderId };
  },
);

export const syncCourierStatusAction = guardedAction(
  { permissions: ['orders.courier'], schema: syncCourierSchema, module: 'orders', action: 'SYNC_COURIER', entityType: 'Order' },
  async ({ input, user }) => {
    const result = await syncCourierStatus(user, input.orderId);
    refreshOrder(input.orderId);
    return result;
  },
);

/** Development-only: advances a demo parcel's scripted journey by one event. */
export const retryCourierWebhookEventAction = guardedAction(
  { permissions: ['settings.manage'], schema: z.object({ eventId: z.string().min(1) }), module: 'settings', action: 'COURIER_WEBHOOK_RETRY', entityType: 'CourierEvent' },
  async ({ input, user }) => {
    const result = await retryCourierWebhookEvent(user, input.eventId);
    revalidatePath('/settings/courier');
    if (result.orderId) revalidatePath(`/orders/${result.orderId}`);
    return result;
  },
);

export const simulateDemoTickAction = guardedAction(
  { permissions: ['orders.courier'], schema: syncCourierSchema, module: 'orders', action: 'DEMO_TICK', entityType: 'Order' },
  async ({ input, user }) => {
    const result = await simulateDemoCourierTick(user, input.orderId);
    refreshOrder(input.orderId);
    return result;
  },
);
