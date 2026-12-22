import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ForbiddenError, NotFoundError } from '@/lib/errors';
import { can, hasStoreAccess } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';


/**
 * Courier tracking timeline for one order.
 *
 * This is deliberately *not* part of the cached order-detail projection: the
 * history is fetched per page when the operator opens the courier section, and
 * no raw request body or provider payload is read. Provider events and the
 * delivery-log entries they produced are merged into one newest-first list so
 * the same fact is never shown twice.
 */

export const ORDER_TRACKING_PAGE_SIZE = 20;

export type OrderCourierTrackingEntry = {
  kind: 'provider-event' | 'delivery-log';
  /** Stable reference: `courier-event:<id>` or `delivery-log:<id>`. */
  reference: string;
  id: string;
  occurredAt: string;
  provider: string | null;
  eventType: string;
  rawStatus: string | null;
  normalizedStatus: string | null;
  message: string | null;
  processingResult: string | null;
  actorName: string | null;
  isSystem: boolean;
  courierEventId: string | null;
};

type TrackingRow = {
  kind: string;
  id: string;
  occurredAt: Date;
  provider: string | null;
  eventType: string | null;
  rawStatus: string | null;
  normalizedStatus: string | null;
  message: string | null;
  processingResult: string | null;
  actorName: string | null;
  isSystem: boolean | null;
  courierEventId: string | null;
};

export type OrderTrackingCursor = { occurredAt: string; id: string };

function encodeCursor(row: TrackingRow): string {
  return Buffer.from(`${row.occurredAt.toISOString()}|${row.id}`, 'utf8').toString('base64url');
}

function decodeCursor(value: string | null | undefined): OrderTrackingCursor | null {
  if (!value) return null;
  try {
    const [occurredAt, id] = Buffer.from(value, 'base64url').toString('utf8').split('|');
    if (!occurredAt || !id) return null;
    const parsed = new Date(occurredAt);
    return Number.isNaN(parsed.getTime()) ? null : { occurredAt: parsed.toISOString(), id };
  } catch {
    return null;
  }
}

/**
 * One page of the merged timeline. The union is evaluated by PostgreSQL so the
 * ordering and the keyset cursor stay correct across both sources.
 */
export async function loadOrderCourierTracking(input: {
  orderId: string;
  cursor?: string | null;
  limit?: number;
}): Promise<{ entries: OrderCourierTrackingEntry[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(input.limit ?? ORDER_TRACKING_PAGE_SIZE, 1), 50);
  const cursor = decodeCursor(input.cursor);
  const rows = await prisma.$queryRaw<TrackingRow[]>`
    SELECT * FROM (
      SELECT
        'provider-event'::text AS kind,
        e."id" AS id,
        COALESCE(e."providerOccurredAt", e."receivedAt") AS "occurredAt",
        e."provider" AS provider,
        e."eventType" AS "eventType",
        e."rawStatus" AS "rawStatus",
        e."normalizedStatus" AS "normalizedStatus",
        (
          SELECT string_agg(l."detail", ' · ' ORDER BY l."createdAt")
          FROM "OrderDeliveryLog" l
          WHERE l."courierEventId" = e."id" AND l."detail" IS NOT NULL
        ) AS message,
        e."processingResult" AS "processingResult",
        NULL::text AS "actorName",
        true AS "isSystem",
        e."id" AS "courierEventId"
      FROM "CourierEvent" e
      WHERE e."orderId" = ${input.orderId}
      UNION ALL
      SELECT
        'delivery-log'::text,
        l."id",
        l."createdAt",
        NULL::text,
        l."event",
        NULL::text,
        NULL::text,
        l."detail",
        NULL::text,
        l."actorName",
        l."isSystem",
        NULL::text
      FROM "OrderDeliveryLog" l
      WHERE l."orderId" = ${input.orderId}
        AND l."courierEventId" IS NULL
        AND l."event" LIKE 'COURIER%'
    ) timeline
    WHERE ${cursor
      ? Prisma.sql`(timeline."occurredAt", timeline."id") < (${new Date(cursor.occurredAt)}, ${cursor.id})`
      : Prisma.sql`TRUE`}
    ORDER BY timeline."occurredAt" DESC, timeline."id" DESC
    LIMIT ${limit + 1}
  `;
  const page = rows.slice(0, limit);
  return {
    entries: page.map((row) => ({
      kind: row.kind === 'provider-event' ? 'provider-event' : 'delivery-log',
      reference: `${row.kind === 'provider-event' ? 'courier-event' : 'delivery-log'}:${row.id}`,
      id: row.id,
      occurredAt: row.occurredAt.toISOString(),
      provider: row.provider,
      eventType: row.eventType ?? 'delivery log',
      rawStatus: row.rawStatus,
      normalizedStatus: row.normalizedStatus,
      message: row.message,
      processingResult: row.processingResult,
      actorName: row.actorName,
      isSystem: row.isSystem ?? true,
      courierEventId: row.courierEventId,
    })),
    nextCursor: rows.length > limit && page.length > 0
      ? encodeCursor(page[page.length - 1] as TrackingRow)
      : null,
  };
}

/**
 * Authorization for the lazy timeline: the caller must see orders and the
 * order's store. Store access is checked against PostgreSQL, never against a
 * cached projection.
 */
export async function authorizeOrderTracking(user: SessionUser, orderId: string): Promise<void> {
  if (!user.isSuperAdmin && !can(user, 'orders.view')) {
    throw new ForbiddenError('You need the "orders.view" permission to read courier tracking.');
  }
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: { storeId: true } });
  if (!order) throw new NotFoundError('Order');
  if (!hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
}
