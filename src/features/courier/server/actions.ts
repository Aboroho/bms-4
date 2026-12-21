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
import {
  courierWebhookRawRequest,
  courierWebhookRequestDetail,
  listCourierWebhookHistory,
} from '@/features/courier/application/queries/courier-webhook-history';
import {
  authorizeOrderTracking,
  loadOrderCourierTracking,
} from '@/features/courier/application/queries/courier-order-tracking';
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

const webhookFilterSchema = z.object({
  provider: z.string().trim().max(40).nullable().optional(),
  result: z.string().trim().max(20).nullable().optional(),
  authentication: z.string().trim().max(30).nullable().optional(),
  eventType: z.string().trim().max(60).nullable().optional(),
  query: z.string().trim().max(120).nullable().optional(),
  cursor: z.string().trim().max(200).nullable().optional(),
});

/** One page of audited webhook attempts; newest first. */
export const loadCourierWebhookHistoryAction = guardedAction(
  { permissions: ['settings.manage'], schema: webhookFilterSchema, module: 'settings', action: 'COURIER_WEBHOOK_HISTORY', entityType: 'CourierWebhookRequest' },
  async ({ input }) => {
    const page = await listCourierWebhookHistory({
      filters: {
        provider: input.provider ?? null,
        result: input.result ?? null,
        authentication: input.authentication ?? null,
        eventType: input.eventType ?? null,
        query: input.query ?? null,
      },
      cursor: input.cursor ?? null,
    });
    return {
      rows: page.rows.map((row) => ({ ...row, receivedAt: row.receivedAt.toISOString() })),
      nextCursor: page.nextCursor,
    };
  },
);

/** Secondary detail for one attempt: no raw body, no headers, no provider payload. */
export const loadCourierWebhookRequestDetailAction = guardedAction(
  { permissions: ['settings.manage'], schema: z.object({ requestId: z.string().min(1).max(40) }), module: 'settings', action: 'COURIER_WEBHOOK_REQUEST_DETAIL', entityType: 'CourierWebhookRequest' },
  async ({ input }) => {
    const detail = await courierWebhookRequestDetail(input.requestId);
    return {
      id: detail.id,
      provider: detail.provider,
      endpoint: detail.endpoint,
      httpMethod: detail.httpMethod,
      contentType: detail.contentType,
      userAgent: detail.userAgent,
      idempotencyKey: detail.idempotencyKey,
      remoteIp: detail.remoteIp,
      contentLength: detail.contentLength,
      authentication: detail.authentication,
      authorizationProvided: detail.authorizationProvided,
      signatureProvided: detail.signatureProvided,
      bodyBytes: detail.bodyBytes,
      bodyTruncated: detail.bodyTruncated,
      rawBodyHash: detail.rawBodyHash,
      jsonParsed: detail.jsonParsed,
      parseError: detail.parseError,
      providerEventId: detail.providerEventId,
      eventType: detail.eventType,
      consignmentId: detail.consignmentId,
      invoice: detail.invoice,
      outcome: detail.outcome,
      httpStatus: detail.httpStatus,
      message: detail.message,
      errorCode: detail.errorCode,
      changeSummary: detail.changeSummary,
      durationMs: detail.durationMs,
      receivedAt: detail.receivedAt.toISOString(),
      processingStartedAt: detail.processingStartedAt?.toISOString() ?? null,
      processingFinishedAt: detail.processingFinishedAt?.toISOString() ?? null,
      courierEventId: detail.courierEventId,
      order: detail.order,
      courierEvent: detail.courierEvent
        ? {
            id: detail.courierEvent.id,
            provider: detail.courierEvent.provider,
            providerEventId: detail.courierEvent.providerEventId,
            eventType: detail.courierEvent.eventType,
            rawStatus: detail.courierEvent.rawStatus,
            normalizedStatus: detail.courierEvent.normalizedStatus,
            processed: detail.courierEvent.processed,
            processingResult: detail.courierEvent.processingResult,
            signatureValid: detail.courierEvent.signatureValid,
            providerOccurredAt: detail.courierEvent.providerOccurredAt?.toISOString() ?? null,
            receivedAt: detail.courierEvent.receivedAt.toISOString(),
          }
        : null,
    };
  },
);

/**
 * Raw request material. Enforced server-side by the dedicated permission: a
 * user who can read ordinary webhook activity cannot reveal stored bodies.
 */
export const revealCourierWebhookRawAction = guardedAction(
  { permissions: ['courier.webhooks.raw'], schema: z.object({ requestId: z.string().min(1).max(40) }), module: 'settings', action: 'COURIER_WEBHOOK_RAW_REVEAL', entityType: 'CourierWebhookRequest' },
  async ({ input }) => {
    const raw = await courierWebhookRawRequest(input.requestId);
    return {
      requestId: raw.id,
      rawBody: raw.rawBody,
      rawBodyHash: raw.rawBodyHash,
      bodyBytes: raw.bodyBytes,
      bodyTruncated: raw.bodyTruncated,
      headers: raw.headers,
      eventPayload: raw.courierEvent?.payload ?? null,
      eventBodyHash: raw.courierEvent?.rawBodyHash ?? null,
    };
  },
);

/** Lazy page of courier tracking for one order (order detail, on demand). */
export const loadOrderCourierTrackingAction = guardedAction(
  { permissions: ['orders.view'], schema: z.object({ orderId: z.string().min(1).max(40), cursor: z.string().max(200).nullable().optional() }), module: 'orders', action: 'VIEW_COURIER_TRACKING', entityType: 'Order' },
  async ({ input, user }) => {
    await authorizeOrderTracking(user, input.orderId);
    return loadOrderCourierTracking({ orderId: input.orderId, cursor: input.cursor ?? null });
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
