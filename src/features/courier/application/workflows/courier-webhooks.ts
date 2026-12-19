import 'server-only';
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { applyCourierDeliveryPolicy, setCourierStatusFromProvider } from '@/features/orders/service';
import { canTransitionCourier } from '@/features/orders/domain/status';
import { getProvider, hasCourierCapability, providerCredentials } from '@/integrations/courier';
import { parseCourierWebhook, sanitizeCourierWebhookEvent, verifyCourierWebhook } from '@/integrations/courier/service';
import { toCourierStatus } from '@/integrations/courier/status-map';
import { isCourierDemoAllowed } from '@/integrations/courier/demo';
import { type SessionUser } from '@/lib/auth/session';
import { getCourierWebhookEvent } from '../queries/courier-webhook-events';
import { isUniqueConflict } from '../commands/book-consignment';
import { eventMetadata, webhookTimestamp } from '../commands/courier-status-sync';

/**
 * Public webhook entry point. Authentication is verified against the exact raw
 * request body before any event or payload is persisted.
 */
export async function processCourierWebhook(input: {
  provider: string;
  rawBody: string;
  headers: Headers;
  payload: unknown;
}): Promise<WebhookResult> {
  const providerId = input.provider.trim().toLowerCase();
  if (providerId === 'demo' && !isCourierDemoAllowed()) {
    return { accepted: false, duplicate: false, reason: 'The demo courier is disabled outside development builds.', statusCode: 403 };
  }
  let provider: ReturnType<typeof getProvider>;
  try {
    provider = getProvider(providerId);
  } catch {
    return { accepted: false, duplicate: false, reason: 'Unknown or unavailable courier provider.', statusCode: 404 };
  }
  if (!hasCourierCapability(provider, 'webhooks')) {
    return { accepted: false, duplicate: false, reason: `${provider.info.name} does not accept webhooks.`, statusCode: 404 };
  }
  const account = await prisma.courierAccount.findUnique({ where: { provider: providerId } });
  const credentials = providerCredentials(account, providerId);
  if (!verifyCourierWebhook(provider, { headers: input.headers, rawBody: input.rawBody, credentials })) {
    return { accepted: false, duplicate: false, reason: 'Webhook authentication failed.', statusCode: 401 };
  }
  const parsed = parseCourierWebhook(provider, input.payload);
  if (!parsed) {
    return { accepted: false, duplicate: false, reason: 'Webhook payload does not match a supported event shape.', statusCode: 400 };
  }
  const event = sanitizeCourierWebhookEvent(provider, parsed, credentials);
  const providerEventId = webhookEventId({ headers: input.headers, event, rawBody: input.rawBody, credentials });
  const rawBodyHash = createHash('sha256').update(input.rawBody, 'utf8').digest('hex');
  let stored = await prisma.courierEvent.findUnique({
    where: { provider_providerEventId: { provider: providerId, providerEventId } },
    select: { id: true, processed: true, processingResult: true, orderId: true },
  });
  if (stored?.processed) {
    return { accepted: true, duplicate: true, reason: stored.processingResult ?? 'Duplicate webhook already processed.', statusCode: 200, orderId: stored.orderId };
  }
  if (stored && isUnmatchedWebhookResult(stored.processingResult)) {
    return { accepted: true, duplicate: true, reason: stored.processingResult, statusCode: 200, orderId: stored.orderId };
  }
  if (!stored) {
    try {
      stored = await prisma.courierEvent.create({
        data: {
          provider: providerId,
          providerEventId,
          eventType: event.eventType.slice(0, 60),
          payload: event.payload as Prisma.InputJsonValue,
          rawBodyHash,
          signatureValid: true,
          processed: false,
        },
        select: { id: true, processed: true, processingResult: true, orderId: true },
      });
    } catch (error) {
      if (!isUniqueConflict(error)) throw error;
      stored = await prisma.courierEvent.findUniqueOrThrow({
        where: { provider_providerEventId: { provider: providerId, providerEventId } },
        select: { id: true, processed: true, processingResult: true, orderId: true },
      });
      if (stored.processed || isUnmatchedWebhookResult(stored.processingResult)) {
        return { accepted: true, duplicate: true, reason: stored.processingResult ?? 'Duplicate webhook already processed.', statusCode: 200, orderId: stored.orderId };
      }
    }
  }

  return processStoredCourierEvent({ storedEventId: stored.id, providerId, provider, event });
}

/** Retry a previously authenticated event after staff have linked its parcel. */
export async function retryCourierWebhookEvent(user: SessionUser, eventId: string): Promise<{ orderId: string | null }> {
  if (!user.isAdministrator && !user.permissions.has('settings.manage')) {
    throw new ForbiddenError('You need the settings.manage permission to retry courier webhooks.');
  }
  const stored = await getCourierWebhookEvent(eventId);
  if (!stored) throw new NotFoundError('Courier event');
  if (!stored.signatureValid) throw new DomainError('An event without valid authentication cannot be replayed.', 'WEBHOOK_UNTRUSTED');
  if (stored.processed) throw new DomainError('This courier event has already been applied.', 'WEBHOOK_ALREADY_PROCESSED');
  if (!isUnmatchedWebhookResult(stored.processingResult) && stored.processingResult !== null) {
    throw new DomainError('This courier event is not in a retryable state.', 'WEBHOOK_NOT_RETRYABLE');
  }
  const provider = getProvider(stored.provider);
  const account = await prisma.courierAccount.findUnique({ where: { provider: stored.provider } });
  const credentials = providerCredentials(account, stored.provider);
  if (!hasCourierCapability(provider, 'webhooks')) throw new DomainError(`${provider.info.name} no longer supports webhook processing.`, 'COURIER_CAPABILITY_UNSUPPORTED');
  const parsed = parseCourierWebhook(provider, stored.payload);
  if (!parsed) throw new DomainError('The stored courier event no longer matches its provider format.', 'WEBHOOK_INVALID_EVENT');
  const event = sanitizeCourierWebhookEvent(provider, parsed, credentials);
  const outcome = await processStoredCourierEvent({
    storedEventId: stored.id,
    providerId: stored.provider,
    provider,
    event,
    allowUnmatchedRetry: true,
    actor: user,
  });
  if (!outcome.accepted) throw new DomainError(outcome.reason ?? 'Courier event retry failed.', 'WEBHOOK_RETRY_REJECTED');
  return { orderId: outcome.orderId ?? null };
}

/**
 * Applies a courier webhook. Idempotent on (provider, providerEventId): a retried
 * delivery is recorded once and the second call reports it was a duplicate.
 * Unknown tracking codes are stored as unprocessed events rather than dropped, so
 * a mis-keyed parcel can be investigated.
 */
type WebhookResult = {
  accepted: boolean;
  duplicate: boolean;
  reason: string | null;
  statusCode: number;
  orderId?: string | null;
};

function webhookEventId(input: {
  headers: Headers;
  event: import('@/integrations/courier/types').CourierWebhookEvent;
  rawBody: string;
  credentials: import('@/integrations/courier/types').CourierCredentials;
}): string {
  const idempotencyKey = input.headers.get('idempotency-key')?.trim();
  // Provider event ids are authoritative. A caller-supplied transport key must
  // never make the same provider event apply twice under a different identifier.
  const source = input.event.providerEventId || idempotencyKey || input.rawBody;
  const containsCredential = [input.credentials.apiKey, input.credentials.secretKey, input.credentials.baseUrl, input.credentials.webhookSecret, input.credentials.paymentApiPath, ...Object.values(input.credentials.fields ?? {})]
    .some((secret) => Boolean(secret && source.includes(secret)));
  if (!containsCredential && source.length <= 120 && /^[\w.:/-]+$/.test(source)) return source;
  return createHash('sha256').update(source).digest('hex');
}

async function findWebhookConsignment(
  tx: Tx,
  provider: string,
  event: import('@/integrations/courier/types').CourierWebhookEvent,
) {
  const identifiers: Prisma.CourierConsignmentWhereInput[] = [];
  if (event.invoice) identifiers.push({ order: { is: { code: event.invoice } } });
  if (event.consignmentId) identifiers.push({ consignmentId: event.consignmentId });
  if (event.trackingCode) identifiers.push({ trackingCode: event.trackingCode });
  if (identifiers.length === 0) return null;
  // Every identifier supplied by the courier must agree. OR matching could
  // attach a stale tracking code to an unrelated invoice's order.
  return tx.courierConsignment.findFirst({
    where: { provider, AND: identifiers },
    select: { id: true, orderId: true, status: true, metadata: true },
  });
}

function isUnmatchedWebhookResult(value: string | null): boolean {
  return Boolean(value?.startsWith('Unmatched:'));
}

/** Applies an authenticated, already-durable event. */
async function processStoredCourierEvent(input: {
  storedEventId: string;
  providerId: string;
  provider: ReturnType<typeof getProvider>;
  event: import('@/integrations/courier/types').CourierWebhookEvent;
  allowUnmatchedRetry?: boolean;
  actor?: SessionUser;
}): Promise<WebhookResult> {
  return withTransaction(async (tx) => {
    const retryConditions: Prisma.CourierEventWhereInput[] = [{ processingResult: null }];
    if (input.allowUnmatchedRetry) retryConditions.push({ processingResult: { startsWith: 'Unmatched:' } });
    const claim = await tx.courierEvent.updateMany({
      where: { id: input.storedEventId, processed: false, OR: retryConditions },
      data: { processingResult: 'processing' },
    });
    if (claim.count === 0) {
      const latest = await tx.courierEvent.findUniqueOrThrow({
        where: { id: input.storedEventId },
        select: { processed: true, processingResult: true, orderId: true },
      });
      if (latest.processed || isUnmatchedWebhookResult(latest.processingResult)) {
        return {
          accepted: true,
          duplicate: true,
          reason: latest.processingResult ?? 'Duplicate webhook already processed.',
          statusCode: 200,
          orderId: latest.orderId,
        };
      }
      throw new DomainError('Webhook processing is already in progress. Retry this event.', 'WEBHOOK_RETRY');
    }

    const matchedConsignment = await findWebhookConsignment(tx, input.providerId, input.event);
    const nextStatus = input.event.status ? toCourierStatus(input.event.normalizedStatus ?? 'unknown') : null;
    let result = `Recorded ${input.event.eventType} notification.`;
    let orderId: string | null = null;
    let processed = true;
    const eventKind = input.event.eventType.trim().toLowerCase();

    if (matchedConsignment) {
      // Different provider event IDs can arrive concurrently. Lock the parcel
      // and order before reading the saved timestamp/status so a stale event is
      // checked against the latest committed webhook, not a racing snapshot.
      await tx.$queryRaw`SELECT "id" FROM "CourierConsignment" WHERE "id" = ${matchedConsignment.id} FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${matchedConsignment.orderId} FOR UPDATE`;
      const consignment = await tx.courierConsignment.findUniqueOrThrow({
        where: { id: matchedConsignment.id },
        select: { id: true, orderId: true, status: true, metadata: true },
      });
      orderId = consignment.orderId;
      const order = await tx.order.findUnique({
        where: { id: consignment.orderId },
        select: { id: true, code: true, storeId: true, courierStatus: true },
      });
      if (eventKind === 'delivery_status' && order && input.event.status && nextStatus) {
        // An active parcel may still report after its exchange replacement is
        // cancelled. Preserve provider facts and any review signal on the
        // courier dimension; user-initiated courier actions are guarded above,
        // and this path never reopens the order or its cancelled lines.
        const rawPayload = eventMetadata(input.event.payload);
        const metadata = eventMetadata(consignment.metadata);
        const incomingAt = webhookTimestamp(input.event.occurredAt);
        const previousAt = typeof metadata.latestDeliveryStatusAt === 'string'
          ? webhookTimestamp(metadata.latestDeliveryStatusAt)
          : null;
        const sameTimeDifferentStatus = Boolean(
          incomingAt && previousAt && incomingAt.getTime() === previousAt.getTime() &&
          typeof metadata.rawStatus === 'string' && metadata.rawStatus !== input.event.status,
        );
        const ambiguousTerminalCorrectionWithoutTime = !incomingAt &&
          ['DELIVERED', 'RETURNED'].includes(order.courierStatus) &&
          ['DELIVERED', 'RETURNED'].includes(nextStatus) && order.courierStatus !== nextStatus;
        const outOfOrder = Boolean(
          (incomingAt && previousAt && incomingAt.getTime() < previousAt.getTime()) ||
          sameTimeDifferentStatus || ambiguousTerminalCorrectionWithoutTime,
        );
        const unrecognizedStatus = input.event.normalizedStatus === null || input.event.normalizedStatus === 'unknown';
        const allowed = canTransitionCourier(order.courierStatus, nextStatus);
        const applied = !unrecognizedStatus && !outOfOrder && allowed && order.courierStatus !== nextStatus
          ? await setCourierStatusFromProvider(tx, order.id, nextStatus, {
              note: input.event.note,
              actorName: input.provider.info.name,
              isSystem: true,
              trackingCode: input.event.trackingCode,
              consignmentStatus: input.event.status,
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
              invoice: input.event.invoice ?? metadata.invoice ?? order.code,
              rawStatus: input.event.status,
              normalizedStatus: input.event.normalizedStatus ?? 'unknown',
              latestDeliveryStatusAt: input.event.occurredAt,
              ...(codAmount !== undefined ? { reportedCodAmount: codAmount } : {}),
              ...(deliveryCharge !== undefined ? { reportedDeliveryCharge: deliveryCharge } : {}),
              ...(rawPayload.return_status !== undefined ? { returnStatus: rawPayload.return_status } : {}),
            };
        await tx.courierConsignment.update({
          where: { id: consignment.id },
          data: {
            ...(!outOfOrder ? { status: input.event.status } : {}),
            metadata: nextMetadata as Prisma.InputJsonValue,
          },
        });

        if (outOfOrder || unrecognizedStatus || !allowed) {
          const conflict = outOfOrder
            ? `${input.provider.info.name} sent a stale or unordered delivery event (${input.event.status} at ${input.event.occurredAt ?? 'unknown time'}); the current courier status ${order.courierStatus} was preserved.`
            : unrecognizedStatus
              ? `${input.provider.info.name} reported an unrecognized courier status "${input.event.status}". The raw status was retained and staff review is required.`
              : `${input.provider.info.name} reports ${input.event.status}; the courier workflow does not allow it from ${order.courierStatus}. The current courier status was preserved.`;
          await tx.order.update({
            where: { id: order.id },
            data: { courierSyncStatus: 'REQUIRED', courierSyncNote: conflict, version: { increment: 1 } },
          });
          result = outOfOrder
            ? `Out-of-order courier event stored but not applied; ${order.courierStatus} remains current.`
            : unrecognizedStatus
              ? `Unknown courier status stored but not applied; ${order.courierStatus} remains current and needs review.`
              : `Courier transition conflict stored but not applied; ${order.courierStatus} remains current.`;
          await recordActivity(tx, input.actor ?? null, {
            module: 'orders',
            action: outOfOrder ? 'COURIER_WEBHOOK_OUT_OF_ORDER' : unrecognizedStatus ? 'COURIER_STATUS_UNKNOWN' : 'COURIER_SYNC_CONFLICT',
            entityType: 'Order',
            entityId: order.id,
            entityRef: order.code,
            storeId: order.storeId,
            reason: conflict,
            beforeData: { courierStatus: order.courierStatus },
            afterData: { courierStatus: order.courierStatus, reportedStatus: nextStatus, rawStatus: input.event.status, occurredAt: input.event.occurredAt },
          });
        } else if (!applied.changed) {
          result = `Status ${input.event.status} recorded; no courier status change was needed.`;
        } else {
          result = `Courier status moved to ${nextStatus}; external status is ${input.event.status}.`;
        }
        if (!outOfOrder && !unrecognizedStatus && allowed && ['PARTIAL_DELIVERED', 'DELIVERED', 'RETURNED'].includes(nextStatus)) {
          await applyCourierDeliveryPolicy(tx, order.id, nextStatus as 'DELIVERED' | 'PARTIAL_DELIVERED' | 'RETURNED', {
            providerName: input.provider.info.name,
            rawStatus: input.event.status,
            note: input.event.note,
          });
        }
      } else if (eventKind === 'tracking_update') {
        const metadata = eventMetadata(consignment.metadata);
        await tx.courierConsignment.update({
          where: { id: consignment.id },
          data: {
            metadata: {
              ...metadata,
              ...(input.event.note ? { latestTrackingMessage: input.event.note } : {}),
              ...(input.event.occurredAt ? { latestTrackingAt: input.event.occurredAt } : {}),
            } as Prisma.InputJsonValue,
          },
        });
        const occurredAt = webhookTimestamp(input.event.occurredAt);
        if (input.event.note) {
          await tx.orderDeliveryLog.create({
            data: {
              orderId: consignment.orderId,
              event: 'COURIER_TRACKING_UPDATE',
              detail: input.event.note.slice(0, 1000),
              actorName: input.provider.info.name,
              isSystem: true,
              ...(occurredAt ? { createdAt: occurredAt } : {}),
            },
          });
        }
        result = input.event.note ? 'Tracking message appended to the order history.' : 'Tracking update stored; it did not include a message.';
      } else if (eventKind === 'consignment_update') {
        const rawPayload = eventMetadata(input.event.payload);
        const changed = Array.isArray(rawPayload.changed) ? rawPayload.changed.filter((value): value is string => typeof value === 'string') : [];
        const metadata = eventMetadata(consignment.metadata);
        await tx.courierConsignment.update({
          where: { id: consignment.id },
          data: {
            metadata: {
              ...metadata,
              latestConsignmentUpdate: rawPayload.values ?? rawPayload,
              latestConsignmentUpdateAt: input.event.occurredAt,
              changedCourierFields: changed,
            } as Prisma.InputJsonValue,
          },
        });
        if (order && changed.length > 0) {
          const note = `${input.provider.info.name} changed courier-side fields: ${changed.join(', ')}. Review the courier event; internal customer details were not overwritten.`;
          await tx.order.update({ where: { id: order.id }, data: { courierSyncStatus: 'REQUIRED', courierSyncNote: note } });
          result = `Courier-side changes recorded for staff review: ${changed.join(', ')}.`;
          await tx.orderDeliveryLog.create({
            data: { orderId: order.id, event: 'COURIER_CONSIGNMENT_UPDATE', detail: result, actorName: input.provider.info.name, isSystem: true },
          });
        }
      }
    } else {
      result = 'Unmatched: webhook stored for staff review; no courier consignment matched all supplied identifiers.';
      processed = false;
    }

    await tx.courierEvent.update({
      where: { id: input.storedEventId },
      data: {
        orderId,
        eventType: input.event.eventType.slice(0, 60),
        normalizedStatus: nextStatus,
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
    return { accepted: true, duplicate: false, reason: result, statusCode: 200, orderId };
  });
}
