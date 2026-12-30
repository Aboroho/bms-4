import 'server-only';

import type { CourierStatus, Prisma } from '@prisma/client';
import { withTransaction } from '@/lib/db-utils';
import type { Tx } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { applyCourierDeliveryPolicy, setCourierStatusFromProvider } from '@/features/orders/server';
import { canTransitionCourier } from '@/features/orders/shared';
import { toCourierStatus } from '@/integrations/courier/status-map';
import type { CourierProvider, CourierWebhookEvent } from '@/integrations/courier/types';

import { lockOrderFinancialContext, recordWebhookCourierDeliveryCharge } from '@/features/financials/server';
import { eventMetadata, webhookTimestamp } from '../commands/courier-status-sync';
import { consignmentBookingInvoice } from '../commands/book-consignment';
import type { SessionUser } from '@/lib/auth/session';
import {
  isRetryableWebhookResult,
  type CourierWebhookChangeSummary,
  type CourierWebhookResult,
} from './courier-webhook-result';

/**
 * Applies one authenticated, already-durable courier event.
 *
 * Order status and line status are never written here: the courier dimension is
 * updated through the existing orders commands, and a delivery report that
 * disagrees with the recorded line outcomes only raises the attention flag
 * (§13). Everything with an external identity is idempotent, so a retried
 * delivery cannot duplicate a status change, a tracking message or a charge.
 */

const HANDLED_EVENT_TYPES = new Set(['delivery_status', 'tracking_update', 'consignment_update']);

/** Notification types the app deliberately retains without acting on them. */
const REFERENCE_ONLY_EVENT_TYPES = new Set([
  'return_list_accepted',
  'payment_request',
  'cancel_request',
  'return_request',
  'pickup_request',
  'user_update',
]);

type MatchedConsignment = {
  id: string;
  orderId: string;
  status: string;
  metadata: Prisma.JsonValue | null;
  consignmentId: string | null;
  trackingCode: string | null;
  orderCode: string;
};

export type ConsignmentMatch =
  | { kind: 'matched'; consignment: MatchedConsignment }
  | { kind: 'mismatch'; consignment: MatchedConsignment; conflicts: string[] }
  | { kind: 'unmatched'; reason: string };

/**
 * Finds the parcel an event belongs to. The provider consignment ID is the only
 * match key; an invoice or tracking code that disagrees with the stored parcel
 * means the event does not belong to that order, so it is retained for review
 * instead of being applied.
 */
export async function findWebhookConsignment(
  tx: Tx,
  provider: string,
  event: CourierWebhookEvent,
): Promise<ConsignmentMatch> {
  const consignmentId = event.consignmentId?.trim();
  if (!consignmentId) {
    return { kind: 'unmatched', reason: 'the event did not include a consignment ID' };
  }
  const row = await tx.courierConsignment.findFirst({
    where: { provider, consignmentId },
    select: {
      id: true,
      orderId: true,
      status: true,
      metadata: true,
      consignmentId: true,
      trackingCode: true,
      order: { select: { code: true } },
    },
  });
  if (!row) {
    return { kind: 'unmatched', reason: `no ${provider} consignment matches ID ${consignmentId}` };
  }
  const consignment: MatchedConsignment = {
    id: row.id,
    orderId: row.orderId,
    status: row.status,
    metadata: row.metadata,
    consignmentId: row.consignmentId,
    trackingCode: row.trackingCode,
    orderCode: row.order.code,
  };
  const conflicts: string[] = [];
  const invoice = event.invoice?.trim();
  // The parcel was booked under the invoice of its time. After a pre-dispatch
  // order-code rename the provider still reports that ORIGINAL invoice, which
  // rename pinned into consignment metadata — accept either the current code
  // (parcels booked under it) or the pinned booking invoice.
  const bookingInvoice = consignmentBookingInvoice(row.metadata, row.order.code);
  if (
    invoice &&
    row.order.code &&
    invoice.toLowerCase() !== row.order.code.trim().toLowerCase() &&
    invoice.toLowerCase() !== bookingInvoice.trim().toLowerCase()
  ) {
    conflicts.push(`invoice "${invoice}" does not match order ${row.order.code}`);
  }
  const trackingCode = event.trackingCode?.trim();
  if (trackingCode && row.trackingCode && trackingCode !== row.trackingCode.trim()) {
    conflicts.push(`tracking code "${trackingCode}" does not match the stored tracking code`);
  }
  return conflicts.length > 0
    ? { kind: 'mismatch', consignment, conflicts }
    : { kind: 'matched', consignment };
}

function duplicateResult(latest: { processed: boolean; processingResult: string | null; orderId: string | null }): CourierWebhookResult {
  const unmatched = !latest.processed && isRetryableWebhookResult(latest.processingResult);
  return {
    accepted: true,
    duplicate: true,
    reason: unmatched
      ? latest.processingResult
      : latest.processingResult ?? 'Duplicate webhook already processed.',
    statusCode: 200,
    outcome: unmatched ? 'UNMATCHED' : 'DUPLICATE',
    authentication: 'VERIFIED',
    errorCode: null,
    eventId: null,
    event: null,
    orderId: latest.orderId,
    changes: null,
  };
}

export async function processStoredCourierEvent(input: {
  storedEventId: string;
  providerId: string;
  provider: CourierProvider;
  event: CourierWebhookEvent;
  allowUnmatchedRetry?: boolean;
  actor?: SessionUser;
}): Promise<CourierWebhookResult> {
  return withTransaction(async (tx) => {
    const retryConditions: Prisma.CourierEventWhereInput[] = [{ processingResult: null }];
    if (input.allowUnmatchedRetry) {
      retryConditions.push({ processingResult: { startsWith: 'Unmatched:' } }, { processingResult: { startsWith: 'Mismatch:' } });
    }
    const claim = await tx.courierEvent.updateMany({
      where: { id: input.storedEventId, processed: false, OR: retryConditions },
      data: { processingResult: 'processing' },
    });
    if (claim.count === 0) {
      const latest = await tx.courierEvent.findUniqueOrThrow({
        where: { id: input.storedEventId },
        select: { processed: true, processingResult: true, orderId: true },
      });
      if (latest.processed || isRetryableWebhookResult(latest.processingResult)) {
        return duplicateResult(latest);
      }
      throw new DomainError('Webhook processing is already in progress. Retry this event.', 'WEBHOOK_RETRY');
    }

    const match = await findWebhookConsignment(tx, input.providerId, input.event);
    const nextStatus: CourierStatus | null = input.event.status ? toCourierStatus(input.event.normalizedStatus ?? 'unknown') : null;
    let result = `Recorded ${input.event.eventType} notification.`;
    let orderId: string | null = null;
    let processed = true;
    let courierEventOutcome: 'PROCESSED' | 'UNMATCHED' | 'CONFLICT' = 'PROCESSED';
    const changes: CourierWebhookChangeSummary = {};
    const eventKind = input.event.eventType.trim().toLowerCase();

    if (match.kind === 'mismatch') {
      orderId = match.consignment.orderId;
      processed = false;
      courierEventOutcome = 'CONFLICT';
      result = `Mismatch: consignment ${match.consignment.consignmentId ?? ''} matched, but ${match.conflicts.join('; ')}. Nothing was applied.`;
      const note = `${input.provider.info.name} event identifiers disagree with the saved parcel: ${match.conflicts.join('; ')}. Review the courier event before applying it.`;
      await tx.order.update({
        where: { id: match.consignment.orderId },
        data: { courierSyncStatus: 'REQUIRED', courierSyncNote: note.slice(0, 1000), version: { increment: 1 } },
      });
      await recordActivity(tx, input.actor ?? null, {
        module: 'orders',
        action: 'COURIER_WEBHOOK_IDENTIFIER_MISMATCH',
        entityType: 'Order',
        entityId: match.consignment.orderId,
        entityRef: match.consignment.orderCode,
        reason: note,
        afterData: {
          rawStatus: input.event.status,
          consignmentId: input.event.consignmentId,
          invoice: input.event.invoice,
          trackingCode: input.event.trackingCode,
        },
      });
      await tx.orderDeliveryLog.create({
        data: {
          orderId: match.consignment.orderId,
          event: 'COURIER_WEBHOOK_MISMATCH',
          detail: note.slice(0, 1000),
          actorName: input.provider.info.name,
          isSystem: true,
          courierEventId: input.storedEventId,
        },
      });
      changes.note = note;
      changes.matching = { matchedBy: 'consignmentId', consignmentId: match.consignment.consignmentId ?? '', note: note.slice(0, 200) };
    } else if (match.kind === 'unmatched') {
      result = `Unmatched: webhook stored for staff review; ${match.reason}.`;
      processed = false;
      courierEventOutcome = 'UNMATCHED';
    } else {
      const consignment = await lockAndReadConsignment(tx, match.consignment);
      orderId = consignment.orderId;
      const order = await tx.order.findUnique({
        where: { id: consignment.orderId },
        select: { id: true, code: true, storeId: true, courierStatus: true, attentionNeeded: true },
      });
      if (order) {
        changes.orderCode = order.code;
        changes.matching = { matchedBy: 'consignmentId', consignmentId: consignment.consignmentId ?? '' };
        if (eventKind === 'delivery_status' && input.event.status && nextStatus) {
          const outcome = await applyDeliveryStatus(tx, {
            provider: input.provider,
            event: input.event,
            nextStatus,
            consignment,
            order,
            storedEventId: input.storedEventId,
            changes,
          });
          result = outcome.result;
        } else if (eventKind === 'tracking_update') {
          result = await applyTrackingUpdate(tx, {
            provider: input.provider,
            event: input.event,
            consignment,
            storedEventId: input.storedEventId,
            changes,
          });
        } else if (eventKind === 'consignment_update') {
          result = await applyConsignmentUpdate(tx, {
            provider: input.provider,
            event: input.event,
            consignment,
            orderId: order.id,
            storedEventId: input.storedEventId,
            changes,
          });
        } else {
          result = await applyReferenceOnlyNotification(tx, {
            provider: input.provider,
            event: input.event,
            order,
            storedEventId: input.storedEventId,
            changes,
          });
        }
      }
    }

    await tx.courierEvent.update({
      where: { id: input.storedEventId },
      data: {
        orderId,
        eventType: input.event.eventType.slice(0, 60),
        normalizedStatus: nextStatus,
        rawStatus: input.event.status?.slice(0, 80) ?? null,
        consignmentId: input.event.consignmentId?.slice(0, 80) ?? null,
        invoice: input.event.invoice?.slice(0, 80) ?? null,
        trackingCode: input.event.trackingCode?.slice(0, 80) ?? null,
        providerOccurredAt: webhookTimestamp(input.event.occurredAt),
        processingResult: result.slice(0, 500),
        processed,
        processedAt: processed ? new Date() : null,
      },
    });
    if (input.actor) {
      await recordActivity(tx, input.actor, {
        module: 'settings',
        action: 'COURIER_WEBHOOK_RETRIED',
        entityType: 'CourierEvent',
        entityId: input.storedEventId,
        entityRef: input.event.providerEventId,
        afterData: { result, orderId },
      });
    }
    return {
      accepted: true,
      duplicate: false,
      reason: result,
      statusCode: 200,
      outcome: courierEventOutcome,
      authentication: 'VERIFIED',
      errorCode: null,
      eventId: input.storedEventId,
      event: {
        providerEventId: input.event.providerEventId,
        eventType: input.event.eventType,
        rawStatus: input.event.status,
        consignmentId: input.event.consignmentId,
        invoice: input.event.invoice,
      },
      orderId,
      changes,
    } satisfies CourierWebhookResult;
  });
}

/** Different events can arrive together; lock the parcel and order first. */
async function lockAndReadConsignment(tx: Tx, match: MatchedConsignment) {
  // Financial context first (AccountingBatch → PaymentBatch → Order), then
  // the parcel row: a webhook-reported delivery charge refreshes the order's
  // settlement and stale snapshot flags, which must never wait on a batch
  // lock held by a resync that is itself waiting for this order.
  await lockOrderFinancialContext(tx, match.orderId);
  await tx.$queryRaw`SELECT "id" FROM "CourierConsignment" WHERE "id" = ${match.id} FOR UPDATE`;
  return tx.courierConsignment.findUniqueOrThrow({
    where: { id: match.id },
    select: { id: true, orderId: true, status: true, metadata: true, consignmentId: true, trackingCode: true },
  });
}

type LockedConsignment = Awaited<ReturnType<typeof lockAndReadConsignment>>;

type MatchOrder = { id: string; code: string; storeId: string; courierStatus: CourierStatus; attentionNeeded: boolean };

async function applyDeliveryStatus(
  tx: Tx,
  input: {
    provider: CourierProvider;
    event: CourierWebhookEvent;
    nextStatus: CourierStatus;
    consignment: LockedConsignment;
    order: MatchOrder;
    storedEventId: string;
    changes: CourierWebhookChangeSummary;
  },
): Promise<{ result: string }> {
  const rawPayload = eventMetadata(input.event.payload);
  const metadata = eventMetadata(input.consignment.metadata);
  const incomingAt = webhookTimestamp(input.event.occurredAt);
  const previousAt = typeof metadata.latestDeliveryStatusAt === 'string'
    ? webhookTimestamp(metadata.latestDeliveryStatusAt)
    : null;
  const sameTimeDifferentStatus = Boolean(
    incomingAt && previousAt && incomingAt.getTime() === previousAt.getTime() &&
    typeof metadata.rawStatus === 'string' && metadata.rawStatus !== input.event.status,
  );
  const ambiguousTerminalCorrectionWithoutTime = !incomingAt &&
    ['DELIVERED', 'RETURNED'].includes(input.order.courierStatus) &&
    ['DELIVERED', 'RETURNED'].includes(input.nextStatus) && input.order.courierStatus !== input.nextStatus;
  const outOfOrder = Boolean(
    (incomingAt && previousAt && incomingAt.getTime() < previousAt.getTime()) ||
    sameTimeDifferentStatus || ambiguousTerminalCorrectionWithoutTime,
  );
  const unrecognizedStatus = input.event.normalizedStatus === null || input.event.normalizedStatus === 'unknown';
  const allowed = canTransitionCourier(input.order.courierStatus, input.nextStatus);
  const shouldApply = !unrecognizedStatus && !outOfOrder && allowed && input.order.courierStatus !== input.nextStatus;
  const applied = shouldApply
    ? await setCourierStatusFromProvider(tx, input.order.id, input.nextStatus, {
        note: input.event.note,
        actorName: input.provider.info.name,
        isSystem: true,
        trackingCode: input.event.trackingCode,
        consignmentStatus: input.event.status,
        courierEventId: input.storedEventId,
      })
    : { changed: false, needsSync: false };
  const codAmount = rawPayload.cod_amount;
  const deliveryCharge = rawPayload.delivery_charge;
  const nextMetadata = outOfOrder
    ? {
        ...metadata,
        lastOutOfOrderDeliveryReport: { status: input.event.status, occurredAt: input.event.occurredAt },
      }
    : {
        ...metadata,
        // Prefer the provider-reported invoice, then the invoice pinned at
        // booking/rename time — the order's CURRENT code only as a last resort
        // (it may have been renamed pre-dispatch after this parcel was booked).
        invoice: input.event.invoice ?? metadata.bookingInvoice ?? metadata.invoice ?? input.order.code,
        rawStatus: input.event.status,
        normalizedStatus: input.event.normalizedStatus ?? 'unknown',
        latestDeliveryStatusAt: input.event.occurredAt,
        ...(input.event.note ? { latestTrackingMessage: input.event.note } : {}),
        ...(codAmount !== undefined ? { reportedCodAmount: codAmount } : {}),
        ...(deliveryCharge !== undefined ? { reportedDeliveryCharge: deliveryCharge } : {}),
        ...(rawPayload.return_status !== undefined ? { returnStatus: rawPayload.return_status } : {}),
      };
  await tx.courierConsignment.update({
    where: { id: input.consignment.id },
    data: {
      ...(!outOfOrder && input.event.status ? { status: input.event.status } : {}),
      metadata: nextMetadata as Prisma.InputJsonValue,
    },
  });

  input.changes.rawStatus = input.event.status;
  input.changes.normalizedStatus = input.event.status ? input.nextStatus : null;
  input.changes.trackingMessage = input.event.note ?? null;

  let result: string;
  if (outOfOrder || unrecognizedStatus || !allowed) {
    const conflict = outOfOrder
      ? `${input.provider.info.name} sent a stale or unordered delivery event (${input.event.status} at ${input.event.occurredAt ?? 'unknown time'}); the current courier status ${input.order.courierStatus} was preserved.`
      : unrecognizedStatus
        ? `${input.provider.info.name} reported an unrecognized courier status "${input.event.status}". The raw status was retained and staff review is required.`
        : `${input.provider.info.name} reports ${input.event.status}; the courier workflow does not allow it from ${input.order.courierStatus}. The current courier status was preserved.`;
    await tx.order.update({
      where: { id: input.order.id },
      data: { courierSyncStatus: 'REQUIRED', courierSyncNote: conflict, version: { increment: 1 } },
    });
    result = outOfOrder
      ? `Out-of-order courier event stored but not applied; ${input.order.courierStatus} remains current.`
      : unrecognizedStatus
        ? `Unknown courier status stored but not applied; ${input.order.courierStatus} remains current and needs review.`
        : `Courier transition conflict stored but not applied; ${input.order.courierStatus} remains current.`;
    input.changes.courierStatus = { from: input.order.courierStatus, to: null };
    input.changes.courierSyncStatus = 'REQUIRED';
    input.changes.note = conflict;
    await recordActivity(tx, null, {
      module: 'orders',
      action: outOfOrder ? 'COURIER_WEBHOOK_OUT_OF_ORDER' : unrecognizedStatus ? 'COURIER_STATUS_UNKNOWN' : 'COURIER_SYNC_CONFLICT',
      entityType: 'Order',
      entityId: input.order.id,
      entityRef: input.order.code,
      storeId: input.order.storeId,
      reason: conflict,
      beforeData: { courierStatus: input.order.courierStatus },
      afterData: { courierStatus: input.order.courierStatus, reportedStatus: input.nextStatus, rawStatus: input.event.status, occurredAt: input.event.occurredAt },
    });
  } else if (!applied.changed) {
    result = `Status ${input.event.status} recorded; no courier status change was needed.`;
    // The message is still a provider fact: keep it in the delivery history even
    // when the courier status itself did not move.
    if (input.event.note) {
      await tx.orderDeliveryLog.create({
        data: {
          orderId: input.order.id,
          event: 'COURIER_TRACKING_UPDATE',
          detail: input.event.note.slice(0, 1000),
          actorName: input.provider.info.name,
          isSystem: true,
          courierEventId: input.storedEventId,
          ...(incomingAt ? { createdAt: incomingAt } : {}),
        },
      });
    }
  } else {
    result = `Courier status moved to ${input.nextStatus}; external status is ${input.event.status}.`;
    input.changes.courierStatus = { from: input.order.courierStatus, to: input.nextStatus };
    input.changes.courierSyncStatus = applied.needsSync ? 'REQUIRED' : 'OK';
  }

  if (!outOfOrder && deliveryCharge !== undefined) {
    const charge = await recordWebhookCourierDeliveryCharge(tx, {
      orderId: input.order.id,
      provider: input.provider.info.id,
      consignmentId: input.consignment.consignmentId ?? '',
      providerStatus: input.event.status,
      reportedAt: incomingAt ?? new Date(),
      amount: deliveryCharge as string | number | null | undefined,
    });
    input.changes.deliveryCharge = {
      from: charge.previousAmount,
      to: charge.amount,
      recorded: charge.recorded,
    };
    if (charge.recorded) {
      result = `${result} Courier delivery charge ${charge.amount} recorded on the order's charges (the customer-facing delivery charge was left unchanged).`;
    } else if (charge.skipped === 'payment-reconciliation') {
      result = `${result} The courier payment reconciliation already holds this consignment's delivery charge, so it was not recorded twice.`;
    }
  }

  if (shouldApply && ['DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED'].includes(input.nextStatus)) {
    await applyCourierDeliveryPolicy(tx, input.order.id, input.nextStatus as 'DELIVERED' | 'PARTIAL_DELIVERED' | 'RETURNED', {
      providerName: input.provider.info.name,
      rawStatus: input.event.status ?? '',
      note: input.event.note,
      courierEventId: input.storedEventId,
    });
    const updated = await tx.order.findUnique({ where: { id: input.order.id }, select: { attentionNeeded: true } });
    if (updated && updated.attentionNeeded !== input.order.attentionNeeded) {
      input.changes.attentionNeeded = updated.attentionNeeded;
    }
  }
  return { result };
}

async function applyTrackingUpdate(
  tx: Tx,
  input: {
    provider: CourierProvider;
    event: CourierWebhookEvent;
    consignment: LockedConsignment;
    storedEventId: string;
    changes: CourierWebhookChangeSummary;
  },
): Promise<string> {
  const metadata = eventMetadata(input.consignment.metadata);
  await tx.courierConsignment.update({
    where: { id: input.consignment.id },
    data: {
      metadata: {
        ...metadata,
        ...(input.event.note ? { latestTrackingMessage: input.event.note } : {}),
        ...(input.event.occurredAt ? { latestTrackingAt: input.event.occurredAt } : {}),
      } as Prisma.InputJsonValue,
    },
  });
  const occurredAt = webhookTimestamp(input.event.occurredAt);
  input.changes.trackingMessage = input.event.note ?? null;
  input.changes.rawStatus = input.event.status;
  if (input.event.note) {
    await tx.orderDeliveryLog.create({
      data: {
        orderId: input.consignment.orderId,
        event: 'COURIER_TRACKING_UPDATE',
        detail: input.event.note.slice(0, 1000),
        actorName: input.provider.info.name,
        isSystem: true,
        courierEventId: input.storedEventId,
        ...(occurredAt ? { createdAt: occurredAt } : {}),
      },
    });
  }
  return input.event.note ? 'Tracking message appended to the order history.' : 'Tracking update stored; it did not include a message.';
}

async function applyConsignmentUpdate(
  tx: Tx,
  input: {
    provider: CourierProvider;
    event: CourierWebhookEvent;
    consignment: LockedConsignment;
    orderId: string;
    storedEventId: string;
    changes: CourierWebhookChangeSummary;
  },
): Promise<string> {
  const rawPayload = eventMetadata(input.event.payload);
  const changed = Array.isArray(rawPayload.changed)
    ? rawPayload.changed.filter((value): value is string => typeof value === 'string')
    : [];
  const metadata = eventMetadata(input.consignment.metadata);
  await tx.courierConsignment.update({
    where: { id: input.consignment.id },
    data: {
      metadata: {
        ...metadata,
        latestConsignmentUpdate: rawPayload.values ?? rawPayload,
        latestConsignmentUpdateAt: input.event.occurredAt,
        changedCourierFields: changed,
      } as Prisma.InputJsonValue,
    },
  });
  input.changes.note = changed.length > 0
    ? `Courier-side fields changed: ${changed.join(', ')}.`
    : 'Consignment update stored without a list of changed fields.';
  if (changed.length === 0) return 'Consignment update stored; it did not list changed fields.';
  const note = `${input.provider.info.name} changed courier-side fields: ${changed.join(', ')}. Review the courier event; internal customer details were not overwritten.`;
  await tx.order.update({ where: { id: input.orderId }, data: { courierSyncStatus: 'REQUIRED', courierSyncNote: note } });
  input.changes.courierSyncStatus = 'REQUIRED';
  await tx.orderDeliveryLog.create({
    data: {
      orderId: input.orderId,
      event: 'COURIER_CONSIGNMENT_UPDATE',
      detail: note.slice(0, 1000),
      actorName: input.provider.info.name,
      isSystem: true,
      courierEventId: input.storedEventId,
    },
  });
  return `Courier-side changes recorded for staff review: ${changed.join(', ')}.`;
}

/**
 * Notification types with no approved internal workflow. They are retained and,
 * when the app does not recognise them at all, flagged for staff review — no
 * financial, inventory, customer or order operation is invented for them.
 */
async function applyReferenceOnlyNotification(
  tx: Tx,
  input: {
    provider: CourierProvider;
    event: CourierWebhookEvent;
    order: MatchOrder;
    storedEventId: string;
    changes: CourierWebhookChangeSummary;
  },
): Promise<string> {
  const eventKind = input.event.eventType.trim().toLowerCase();
  if (REFERENCE_ONLY_EVENT_TYPES.has(eventKind)) {
    input.changes.note = 'Retained for reference; this app has no automated workflow for this notification type.';
    return `Recorded ${input.event.eventType} notification. It is retained for reference; no order, courier, financial or inventory change was made.`;
  }
  const note = `${input.provider.info.name} sent an unrecognised notification type "${input.event.eventType}". The event was retained and needs review.`;
  await tx.order.update({
    where: { id: input.order.id },
    data: { courierSyncStatus: 'REQUIRED', courierSyncNote: note.slice(0, 1000) },
  });
  await recordActivity(tx, null, {
    module: 'orders',
    action: 'COURIER_WEBHOOK_UNSUPPORTED_TYPE',
    entityType: 'Order',
    entityId: input.order.id,
    entityRef: input.order.code,
    storeId: input.order.storeId,
    reason: note,
    afterData: { notificationType: input.event.eventType, rawStatus: input.event.status },
  });
  input.changes.note = note;
  input.changes.courierSyncStatus = 'REQUIRED';
  return `Unrecognised notification type "${input.event.eventType}" retained for review; no business change was applied.`;
}

export { HANDLED_EVENT_TYPES, REFERENCE_ONLY_EVENT_TYPES };
