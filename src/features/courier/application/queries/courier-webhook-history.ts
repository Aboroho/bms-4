import 'server-only';

import type { Prisma, WebhookAuthentication, WebhookRequestOutcome } from '@prisma/client';
import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';
import { can } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';


/**
 * Webhook request history for the settings screen.
 *
 * The list never selects a raw body or a provider payload: those are fetched
 * only when an authorised user reveals one specific request.
 */

export const COURIER_WEBHOOK_PAGE_SIZE = 15;

/**
 * Whether a user may reveal stored request bodies, headers and provider
 * payloads. This is a separate grant from ordinary settings access so an
 * operator who reviews courier activity cannot read retained customer data.
 */
export function canRevealCourierWebhookRaw(user: SessionUser): boolean {
  return can(user, 'courier.webhooks.raw.view');
}

export type CourierWebhookHistoryFilters = {
  provider: string | null;
  result: string | null;
  authentication: string | null;
  eventType: string | null;
  query: string | null;
};

export type CourierWebhookHistoryRow = {
  id: string;
  provider: string;
  eventType: string | null;
  providerEventId: string | null;
  consignmentId: string | null;
  invoice: string | null;
  outcome: WebhookRequestOutcome;
  authentication: WebhookAuthentication;
  httpStatus: number;
  httpMethod: string;
  message: string | null;
  errorCode: string | null;
  receivedAt: Date;
  durationMs: number | null;
  hasRawBody: boolean;
  courierEventId: string | null;
  order: { id: string; code: string } | null;
  courierEvent: {
    id: string;
    processed: boolean;
    processingResult: string | null;
    normalizedStatus: string | null;
    rawStatus: string | null;
    eventType: string;
  } | null;
};

const RESULT_TO_OUTCOME: Record<string, WebhookRequestOutcome> = {
  processed: 'PROCESSED',
  duplicate: 'DUPLICATE',
  unmatched: 'UNMATCHED',
  conflict: 'CONFLICT',
  rejected: 'REJECTED',
  failed: 'FAILED',
  pending: 'PENDING',
};

export type CourierWebhookCursor = { receivedAt: string; id: string };

export function encodeCourierWebhookCursor(cursor: CourierWebhookCursor): string {
  return Buffer.from(`${cursor.receivedAt}|${cursor.id}`, 'utf8').toString('base64url');
}

export function decodeCourierWebhookCursor(value: string | null | undefined): CourierWebhookCursor | null {
  if (!value) return null;
  try {
    const [receivedAt, id] = Buffer.from(value, 'base64url').toString('utf8').split('|');
    if (!receivedAt || !id) return null;
    const parsed = new Date(receivedAt);
    return Number.isNaN(parsed.getTime()) ? null : { receivedAt: parsed.toISOString(), id };
  } catch {
    return null;
  }
}

function historyWhere(filters: CourierWebhookHistoryFilters): Prisma.CourierWebhookRequestWhereInput {
  const and: Prisma.CourierWebhookRequestWhereInput[] = [];
  if (filters.provider) and.push({ provider: filters.provider });
  if (filters.authentication) and.push({ authentication: filters.authentication as WebhookAuthentication });
  if (filters.result) {
    const outcome = RESULT_TO_OUTCOME[filters.result];
    if (outcome) and.push({ outcome });
  }
  if (filters.eventType) and.push({ eventType: { contains: filters.eventType, mode: 'insensitive' } });
  const query = filters.query?.trim();
  if (query) {
    and.push({
      OR: [
        { id: query },
        { providerEventId: { contains: query, mode: 'insensitive' } },
        { consignmentId: { contains: query, mode: 'insensitive' } },
        { invoice: { contains: query, mode: 'insensitive' } },
        { orderId: query },
        { order: { is: { code: { contains: query, mode: 'insensitive' } } } },
      ],
    });
  }
  return and.length > 0 ? { AND: and } : {};
}

/** Newest-first page of request attempts, filtered and keyset-paginated. */
export async function listCourierWebhookHistory(input: {
  filters: CourierWebhookHistoryFilters;
  cursor?: string | null;
  limit?: number;
}): Promise<{ rows: CourierWebhookHistoryRow[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(input.limit ?? COURIER_WEBHOOK_PAGE_SIZE, 1), 50);
  const cursor = decodeCourierWebhookCursor(input.cursor);
  const where = historyWhere(input.filters);
  const rows = await prisma.courierWebhookRequest.findMany({
    where: cursor
      ? {
          AND: [
            where,
            {
              OR: [
                { receivedAt: { lt: new Date(cursor.receivedAt) } },
                { receivedAt: new Date(cursor.receivedAt), id: { lt: cursor.id } },
              ],
            },
          ],
        }
      : where,
    orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    select: {
      id: true,
      provider: true,
      eventType: true,
      providerEventId: true,
      consignmentId: true,
      invoice: true,
      outcome: true,
      authentication: true,
      httpStatus: true,
      httpMethod: true,
      message: true,
      errorCode: true,
      receivedAt: true,
      durationMs: true,
      bodyTruncated: true,
      bodyBytes: true,
      courierEventId: true,
      order: { select: { id: true, code: true } },
      courierEvent: {
        select: {
          id: true,
          processed: true,
          processingResult: true,
          normalizedStatus: true,
          rawStatus: true,
          eventType: true,
        },
      },
    },
  });
  const page = rows.slice(0, limit);
  return {
    rows: page.map((row) => ({
      id: row.id,
      provider: row.provider,
      eventType: row.eventType ?? row.courierEvent?.eventType ?? null,
      providerEventId: row.providerEventId,
      consignmentId: row.consignmentId,
      invoice: row.invoice,
      outcome: row.outcome,
      authentication: row.authentication,
      httpStatus: row.httpStatus,
      httpMethod: row.httpMethod,
      message: row.message,
      errorCode: row.errorCode,
      receivedAt: row.receivedAt,
      durationMs: row.durationMs,
      hasRawBody: !row.bodyTruncated && (row.bodyBytes ?? 0) > 0,
      courierEventId: row.courierEventId,
      order: row.order,
      courierEvent: row.courierEvent,
    })),
    nextCursor: rows.length > limit
      ? encodeCourierWebhookCursor({
          receivedAt: page[page.length - 1]!.receivedAt.toISOString(),
          id: page[page.length - 1]!.id,
        })
      : null,
  };
}

/** Distinct values used to offer filters that match what is actually stored. */
export async function courierWebhookFilterOptions(): Promise<{ providers: string[]; eventTypes: string[] }> {
  const [providers, eventTypes] = await Promise.all([
    prisma.courierWebhookRequest.findMany({ distinct: ['provider'], select: { provider: true }, orderBy: { provider: 'asc' } }),
    prisma.courierWebhookRequest.findMany({
      distinct: ['eventType'],
      where: { eventType: { not: null } },
      select: { eventType: true },
      orderBy: { eventType: 'asc' },
      take: 30,
    }),
  ]);
  return {
    providers: providers.map((row) => row.provider),
    eventTypes: eventTypes.map((row) => row.eventType).filter((value): value is string => Boolean(value)),
  };
}

/** Detail without a raw body, headers or provider payload. */
export async function courierWebhookRequestDetail(requestId: string) {
  const row = await prisma.courierWebhookRequest.findUnique({
    where: { id: requestId },
    select: {
      id: true,
      provider: true,
      endpoint: true,
      httpMethod: true,
      contentType: true,
      userAgent: true,
      idempotencyKey: true,
      remoteIp: true,
      contentLength: true,
      authentication: true,
      authorizationProvided: true,
      signatureProvided: true,
      bodyBytes: true,
      bodyTruncated: true,
      rawBodyHash: true,
      jsonParsed: true,
      parseError: true,
      providerEventId: true,
      eventType: true,
      consignmentId: true,
      invoice: true,
      outcome: true,
      httpStatus: true,
      message: true,
      errorCode: true,
      changeSummary: true,
      processingStartedAt: true,
      processingFinishedAt: true,
      durationMs: true,
      receivedAt: true,
      courierEventId: true,
      order: { select: { id: true, code: true } },
      courierEvent: {
        select: {
          id: true,
          provider: true,
          providerEventId: true,
          eventType: true,
          rawStatus: true,
          normalizedStatus: true,
          processed: true,
          processingResult: true,
          providerOccurredAt: true,
          receivedAt: true,
          signatureValid: true,
        },
      },
    },
  });
  if (!row) throw new NotFoundError('Courier webhook request');
  return row;
}

/**
 * Raw request material. Callers must have checked the dedicated raw-data
 * permission first; this function never authorizes on its own and is only ever
 * reached through a guarded action.
 */
export async function courierWebhookRawRequest(requestId: string) {
  const row = await prisma.courierWebhookRequest.findUnique({
    where: { id: requestId },
    select: {
      id: true,
      rawBody: true,
      headers: true,
      rawBodyHash: true,
      bodyBytes: true,
      bodyTruncated: true,
      courierEvent: { select: { payload: true, rawBodyHash: true } },
    },
  });
  if (!row) throw new NotFoundError('Courier webhook request');
  return row;
}

/** Raw material for one stored logical event, used by the order timeline. */
export async function courierEventRawPayload(eventId: string) {
  const row = await prisma.courierEvent.findUnique({
    where: { id: eventId },
    select: { id: true, payload: true, rawBodyHash: true },
  });
  if (!row) throw new NotFoundError('Courier event');
  return row;
}
