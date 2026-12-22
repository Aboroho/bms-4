import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { DomainError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { getProvider, hasCourierCapability, providerCredentials } from '@/integrations/courier';
import { parseCourierWebhook, sanitizeCourierWebhookEvent, verifyCourierWebhook } from '@/integrations/courier/service';
import type { CourierCredentials, CourierWebhookEvent } from '@/integrations/courier/types';
import { isCourierDemoAllowed } from '@/integrations/courier/demo';

import { getCourierWebhookEvent } from '../queries/courier-webhook-events';
import { isUniqueConflict } from '../commands/book-consignment';
import {
  isRetryableWebhookResult,
  rejectedCourierWebhookResult,
  type CourierWebhookEventFacts,
  type CourierWebhookResult,
} from './courier-webhook-result';
import { processStoredCourierEvent } from './courier-webhook-processing';
import { requireResourceStorePermission } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';
import {
  changeSummaryJson,
  completeCourierWebhookRequest,
  courierWebhookCredentialPresence,
  recordCourierWebhookRetryAttempt,
  sha256Hex,
} from './courier-webhook-requests';

export { findWebhookConsignment } from './courier-webhook-processing';
export { isMismatchedWebhookResult, isRetryableWebhookResult, isUnmatchedWebhookResult } from './courier-webhook-result';
export type { CourierWebhookChangeSummary, CourierWebhookResult } from './courier-webhook-result';

/**
 * Public webhook entry point.
 *
 * Authentication is verified against the exact raw request body before any
 * event is stored, and the provider event ID is the authoritative logical
 * identity. The caller (see `courier-webhook-http.ts`) records one audit row per
 * HTTP attempt around this function, so duplicates, rejections and retries are
 * all visible without changing the processing rules here.
 */
export async function processCourierWebhook(input: {
  provider: string;
  rawBody: string;
  headers: Headers;
  payload: unknown;
}): Promise<CourierWebhookResult> {
  const providerId = input.provider.trim().toLowerCase();
  if (providerId === 'demo' && !isCourierDemoAllowed()) {
    return rejectedCourierWebhookResult({
      reason: 'The demo courier is disabled outside development builds.',
      statusCode: 403,
      errorCode: 'DEMO_DISABLED',
    });
  }
  let provider: ReturnType<typeof getProvider>;
  try {
    provider = getProvider(providerId);
  } catch {
    return rejectedCourierWebhookResult({
      reason: 'Unknown or unavailable courier provider.',
      statusCode: 404,
      errorCode: 'PROVIDER_UNKNOWN',
    });
  }
  if (!hasCourierCapability(provider, 'webhooks')) {
    return rejectedCourierWebhookResult({
      reason: `${provider.info.name} does not accept webhooks.`,
      statusCode: 404,
      errorCode: 'PROVIDER_NO_WEBHOOKS',
    });
  }
  /*
   * Courier accounts are store-owned, so a provider webhook can match more than
   * one account. The request is attributed to the account whose credentials
   * verify the signature — the same verification as before, never weakened —
   * and falls back to deployment environment credentials for installations that
   * configure providers without database accounts.
   */
  const candidateAccounts = await prisma.courierAccount.findMany({
    where: { provider: providerId, isActive: true },
    orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
  });
  let account: (typeof candidateAccounts)[number] | null = null;
  let credentials: CourierCredentials | null = null;
  for (const candidate of candidateAccounts) {
    const candidateCredentials = providerCredentials(candidate, providerId);
    if (verifyCourierWebhook(provider, { headers: input.headers, rawBody: input.rawBody, credentials: candidateCredentials })) {
      account = candidate;
      credentials = candidateCredentials;
      break;
    }
  }
  if (!credentials) {
    const environmentCredentials = providerCredentials(null, providerId);
    const presence = courierWebhookCredentialPresence(input.headers);
    const credentialsPresent = presence.authorizationProvided || presence.signatureProvided;
    if (!verifyCourierWebhook(provider, { headers: input.headers, rawBody: input.rawBody, credentials: environmentCredentials })) {
      return rejectedCourierWebhookResult({
        reason: 'Webhook authentication failed.',
        statusCode: 401,
        errorCode: credentialsPresent ? 'SIGNATURE_INVALID' : 'CREDENTIALS_MISSING',
        authentication: credentialsPresent ? 'INVALID_SIGNATURE' : 'MISSING_CREDENTIALS',
      });
    }
    credentials = environmentCredentials;
  }
  const resolvedStoreId = account?.storeId ?? null;
  const resolvedAccountId = account?.id ?? null;
  const parsed = parseCourierWebhook(provider, input.payload);
  if (!parsed) {
    return rejectedCourierWebhookResult({
      reason: 'Webhook payload does not match a supported event shape.',
      statusCode: 400,
      errorCode: 'UNSUPPORTED_PAYLOAD',
      authentication: 'VERIFIED',
    });
  }
  const event = sanitizeCourierWebhookEvent(provider, parsed, credentials);
  const facts: CourierWebhookEventFacts = {
    providerEventId: event.providerEventId,
    eventType: event.eventType,
    rawStatus: event.status,
    consignmentId: event.consignmentId,
    invoice: event.invoice,
  };
  const providerEventId = webhookEventId({ headers: input.headers, event, rawBody: input.rawBody, credentials });
  const rawBodyHash = sha256Hex(input.rawBody);

  const idempotencyConflict = await findIdempotencyConflict({
    providerId,
    idempotencyKey: input.headers.get('idempotency-key')?.trim() || null,
    rawBodyHash,
  });
  if (idempotencyConflict) {
    /*
     * A transport key must not turn a different payload into an ordinary
     * duplicate: the attempt is retained, the event is stored unprocessed and
     * flagged, and the provider gets a non-retryable conflict answer.
     */
    const conflict = `Conflict: the idempotency key was already used for a different body (request ${idempotencyConflict.id.slice(0, 12)}…, received ${idempotencyConflict.receivedAt.toISOString()}). Nothing was applied.`;
    const stored = await storeCourierEvent({ providerId, providerEventId, event, rawBodyHash, storeId: resolvedStoreId, accountId: resolvedAccountId });
    await prisma.courierEvent.update({
      where: { id: stored.id },
      data: {
        processingResult: conflict.slice(0, 500),
        processed: false,
        eventType: event.eventType.slice(0, 60),
        rawStatus: event.status?.slice(0, 80) ?? null,
        consignmentId: event.consignmentId?.slice(0, 80) ?? null,
        invoice: event.invoice?.slice(0, 80) ?? null,
        trackingCode: event.trackingCode?.slice(0, 80) ?? null,
      },
    });
    return {
      accepted: false,
      duplicate: false,
      reason: conflict,
      statusCode: 409,
      outcome: 'CONFLICT',
      authentication: 'VERIFIED',
      errorCode: 'IDEMPOTENCY_KEY_REUSED',
      eventId: stored.id,
      event: facts,
      orderId: stored.orderId,
      changes: { note: conflict },
    };
  }

  let stored = await findStoredEvent(providerId, providerEventId);
  if (stored) {
    const existing = duplicateWebhookResult(stored, facts);
    if (existing) return existing;
  }
  if (!stored) {
    stored = await storeCourierEvent({ providerId, providerEventId, event, rawBodyHash, storeId: resolvedStoreId, accountId: resolvedAccountId });
    const existing = duplicateWebhookResult(stored, facts);
    if (existing) return existing;
  }

  const outcome = await processStoredCourierEvent({
    storedEventId: stored.id,
    providerId,
    provider,
    event,
  });
  return { ...outcome, eventId: outcome.eventId ?? stored.id, event: outcome.event ?? facts };
}

/** Retry a previously authenticated event after staff have linked its parcel. */
export async function retryCourierWebhookEvent(user: SessionUser, eventId: string): Promise<{ orderId: string | null }> {
  const stored = await getCourierWebhookEvent(eventId);
  if (!stored) throw new NotFoundError('Courier event');
  // Resolve the owning store for the permission check: the event itself, the
  // order it already matched, or the consignment staff linked in the meantime.
  const linkedConsignment = stored.consignmentId || stored.trackingCode
    ? await prisma.courierConsignment.findFirst({
        where: {
          provider: stored.provider,
          ...(stored.consignmentId ? { consignmentId: stored.consignmentId } : {}),
          ...(stored.trackingCode ? { trackingCode: stored.trackingCode } : {}),
        },
        select: { order: { select: { storeId: true } } },
      })
    : null;
  const linkedOrderStoreId = stored.orderId
    ? (await prisma.order.findUnique({ where: { id: stored.orderId }, select: { storeId: true } }))?.storeId ?? null
    : null;
  requireResourceStorePermission(
    user,
    stored.storeId ?? linkedOrderStoreId ?? linkedConsignment?.order.storeId ?? user.activeStoreId ?? '',
    'courier.webhooks.retry',
  );
  if (!stored.signatureValid) throw new DomainError('An event without valid authentication cannot be replayed.', 'WEBHOOK_UNTRUSTED');
  if (stored.processed) throw new DomainError('This courier event has already been applied.', 'WEBHOOK_ALREADY_PROCESSED');
  if (!isRetryableWebhookResult(stored.processingResult) && stored.processingResult !== null) {
    throw new DomainError('This courier event is not in a retryable state.', 'WEBHOOK_NOT_RETRYABLE');
  }
  const provider = getProvider(stored.provider);
  const account = await prisma.courierAccount.findFirst({
    where: { provider: stored.provider, ...(stored.storeId ? { storeId: stored.storeId } : {}) },
    orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
  });
  const credentials = providerCredentials(account, stored.provider);
  if (!hasCourierCapability(provider, 'webhooks')) throw new DomainError(`${provider.info.name} no longer supports webhook processing.`, 'COURIER_CAPABILITY_UNSUPPORTED');
  const parsed = parseCourierWebhook(provider, stored.payload);
  if (!parsed) throw new DomainError('The stored courier event no longer matches its provider format.', 'WEBHOOK_INVALID_EVENT');
  const event = sanitizeCourierWebhookEvent(provider, parsed, credentials);

  const attemptId = await recordCourierWebhookRetryAttempt({
    provider: stored.provider,
    authentication: 'VERIFIED',
    courierEventId: stored.id,
  });
  const startedAt = new Date();
  try {
    const outcome = await processStoredCourierEvent({
      storedEventId: stored.id,
      providerId: stored.provider,
      provider,
      event,
      allowUnmatchedRetry: true,
      actor: user,
    });
    if (!outcome.accepted) throw new DomainError(outcome.reason ?? 'Courier event retry failed.', 'WEBHOOK_RETRY_REJECTED');
    await completeCourierWebhookRequest(attemptId, {
      outcome: outcome.outcome,
      httpStatus: 200,
      authentication: 'VERIFIED',
      message: outcome.reason,
      courierEventId: stored.id,
      orderId: outcome.orderId,
      changeSummary: changeSummaryJson(outcome.changes),
      processingStartedAt: startedAt,
      processingFinishedAt: new Date(),
      durationMs: Date.now() - startedAt.getTime(),
    });
    return { orderId: outcome.orderId ?? null };
  } catch (error) {
    await completeCourierWebhookRequest(attemptId, {
      outcome: 'FAILED',
      httpStatus: 500,
      authentication: 'VERIFIED',
      message: 'The stored event could not be replayed.',
      errorCode: error instanceof DomainError ? error.code : 'RETRY_FAILED',
      courierEventId: stored.id,
      processingStartedAt: startedAt,
      processingFinishedAt: new Date(),
      durationMs: Date.now() - startedAt.getTime(),
    }).catch(() => undefined);
    throw error;
  }
}

/*
 * Provider event ids are authoritative. A caller-supplied transport key must
 * never make the same provider event apply twice under a different identifier,
 * and a credential must never end up inside a stored identifier.
 */
function webhookEventId(input: {
  headers: Headers;
  event: CourierWebhookEvent;
  rawBody: string;
  credentials: CourierCredentials;
}): string {
  const idempotencyKey = input.headers.get('idempotency-key')?.trim();
  const source = input.event.providerEventId || idempotencyKey || input.rawBody;
  const containsCredential = [input.credentials.apiKey, input.credentials.secretKey, input.credentials.baseUrl, input.credentials.webhookSecret, input.credentials.paymentApiPath, ...Object.values(input.credentials.fields ?? {})]
    .some((secret) => Boolean(secret && source.includes(secret)));
  if (!containsCredential && source.length <= 120 && /^[\w.:/-]+$/.test(source)) return source;
  return sha256Hex(source);
}

type StoredEventRow = { id: string; processed: boolean; processingResult: string | null; orderId: string | null };

async function findStoredEvent(provider: string, providerEventId: string): Promise<StoredEventRow | null> {
  return prisma.courierEvent.findUnique({
    where: { provider_providerEventId: { provider, providerEventId } },
    select: { id: true, processed: true, processingResult: true, orderId: true },
  });
}

/**
 * Stores the authenticated logical event exactly once. Two deliveries can
 * create the same identity at the same time; the unique constraint decides and
 * the loser re-reads the winner.
 */
async function storeCourierEvent(input: {
  providerId: string;
  providerEventId: string;
  event: CourierWebhookEvent;
  rawBodyHash: string;
  /** Store/account the delivery was verified against, when one matched. */
  storeId?: string | null;
  accountId?: string | null;
}): Promise<StoredEventRow> {
  try {
    return await prisma.courierEvent.create({
      data: {
        provider: input.providerId,
        storeId: input.storeId ?? null,
        providerEventId: input.providerEventId,
        eventType: input.event.eventType.slice(0, 60),
        payload: input.event.payload as Prisma.InputJsonValue,
        rawBodyHash: input.rawBodyHash,
        rawStatus: input.event.status?.slice(0, 80) ?? null,
        consignmentId: input.event.consignmentId?.slice(0, 80) ?? null,
        invoice: input.event.invoice?.slice(0, 80) ?? null,
        trackingCode: input.event.trackingCode?.slice(0, 80) ?? null,
        providerOccurredAt: parseProviderTimestamp(input.event.occurredAt),
        signatureValid: true,
        processed: false,
      },
      select: { id: true, processed: true, processingResult: true, orderId: true },
    });
  } catch (error) {
    if (!isUniqueConflict(error)) throw error;
    return prisma.courierEvent.findUniqueOrThrow({
      where: { provider_providerEventId: { provider: input.providerId, providerEventId: input.providerEventId } },
      select: { id: true, processed: true, processingResult: true, orderId: true },
    });
  }
}

function parseProviderTimestamp(value: string | null | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Already-applied and already-retained events are answered, never re-applied. */
function duplicateWebhookResult(stored: StoredEventRow, facts: CourierWebhookEventFacts): CourierWebhookResult | null {
  if (stored.processed) {
    return {
      accepted: true,
      duplicate: true,
      reason: stored.processingResult ?? 'Duplicate webhook already processed.',
      statusCode: 200,
      outcome: 'DUPLICATE',
      authentication: 'VERIFIED',
      errorCode: null,
      eventId: stored.id,
      event: facts,
      orderId: stored.orderId,
      changes: null,
    };
  }
  if (isRetryableWebhookResult(stored.processingResult)) {
    return {
      accepted: true,
      duplicate: true,
      reason: stored.processingResult,
      statusCode: 200,
      outcome: 'UNMATCHED',
      authentication: 'VERIFIED',
      errorCode: null,
      eventId: stored.id,
      event: facts,
      orderId: stored.orderId,
      changes: null,
    };
  }
  return null;
}

async function findIdempotencyConflict(input: {
  providerId: string;
  idempotencyKey: string | null;
  rawBodyHash: string;
}): Promise<{ id: string; receivedAt: Date } | null> {
  if (!input.idempotencyKey) return null;
  return prisma.courierWebhookRequest.findFirst({
    where: {
      provider: input.providerId,
      idempotencyKey: input.idempotencyKey,
      // Only rows that kept their body can be compared; an oversize attempt
      // stored no bytes and cannot prove a different payload.
      rawBodyHash: { not: input.rawBodyHash },
    },
    orderBy: { receivedAt: 'asc' },
    select: { id: true, receivedAt: true },
  });
}
