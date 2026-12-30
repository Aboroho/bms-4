import 'server-only';

import { prisma } from '@/lib/db';
import { recordActivity } from '@/lib/activity';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { requireStorePermission } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { endOfBusinessDay, parseBusinessDate } from '@/lib/dates';
import { enqueueOrderSpreadsheetSync } from '../../infrastructure/sync-outbox';

export type HistoricalSyncInput = {
  storeId: string;
  destinationId?: string | null;
  /** Business-date bounds (yyyy-MM-dd) on the order date; omit for all orders. */
  from?: string | null;
  to?: string | null;
};

const MAX_HISTORICAL_ORDERS = 5000;
const CHUNK_SIZE = 250;

function dateBounds(input: HistoricalSyncInput): { from?: Date; to?: Date } {
  const parse = (value: string | null | undefined, label: string): Date | undefined => {
    if (!value) return undefined;
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return parseBusinessDate(value);
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) throw new ValidationError(`Enter a valid ${label} date.`);
    return date;
  };
  const from = parse(input.from, 'from');
  const toDate = parse(input.to, 'to');
  const to = toDate && /^\d{4}-\d{2}-\d{2}$/.test(input.to ?? '') ? endOfBusinessDay(toDate) : toDate;
  if (from && to && from > to) throw new ValidationError('The from date must be on or before the to date.');
  return { from, to };
}

async function prepareHistoricalSync(user: SessionUser, input: HistoricalSyncInput) {
  requireStorePermission(user, input.storeId, 'orders.spreadsheet.manage');
  if (input.destinationId) {
    const destination = await prisma.orderSpreadsheetDestination.findUnique({
      where: { id: input.destinationId },
      select: { isEnabled: true, profile: { select: { storeId: true, enabled: true } } },
    });
    if (!destination || destination.profile.storeId !== input.storeId) {
      throw new NotFoundError('Spreadsheet destination');
    }
    if (!destination.isEnabled || !destination.profile.enabled) {
      throw new ValidationError('Enable that destination before syncing existing orders to it.');
    }
  } else {
    const profile = await prisma.orderSpreadsheetProfile.findFirst({
      where: { storeId: input.storeId, enabled: true, destinations: { some: { isEnabled: true } } },
      select: { id: true },
    });
    if (!profile) {
      throw new ValidationError('Enable a spreadsheet destination for this store before syncing existing orders.');
    }
  }
  const { from, to } = dateBounds(input);
  const where = {
    storeId: input.storeId,
    ...(from || to
      ? { orderDate: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } }
      : {}),
  };
  return where;
}

/** Preview count for the explicit "Sync existing orders" action. */
export async function countHistoricalOrders(user: SessionUser, input: HistoricalSyncInput): Promise<number> {
  const where = await prepareHistoricalSync(user, input);
  return prisma.order.count({ where });
}

/**
 * Explicit historical backfill: enqueues existing orders (bounded, oldest
 * first) through the coalescing outbox. Nothing is written to Google here —
 * the worker reconciles by order code, so re-running is safe. When a
 * destination is chosen the queue rows are scoped to ONLY that destination
 * (the worker preserves the targeting through failures and retries); when
 * omitted, the all-destinations scope is used. Pausing a backfill =
 * disabling the destination(s); already-queued rows for disabled
 * destinations are skipped by the worker.
 */
export async function triggerHistoricalSync(
  user: SessionUser,
  input: HistoricalSyncInput,
): Promise<{ matched: number; enqueued: number; capped: boolean }> {
  const where = await prepareHistoricalSync(user, input);
  const matched = await prisma.order.count({ where });
  const orders = await prisma.order.findMany({
    where,
    orderBy: [{ orderDate: 'asc' }, { id: 'asc' }],
    take: MAX_HISTORICAL_ORDERS,
    select: { id: true },
  });

  let enqueued = 0;
  for (let start = 0; start < orders.length; start += CHUNK_SIZE) {
    const chunk = orders.slice(start, start + CHUNK_SIZE);
    const added = await prisma.$transaction(async (tx) => {
      let count = 0;
      for (const order of chunk) {
        if (await enqueueOrderSpreadsheetSync(tx, order.id, input.destinationId ?? null)) count += 1;
      }
      return count;
    });
    enqueued += added;
  }

  await recordActivity(prisma, user, {
    module: 'orders',
    action: 'SPREADSHEET_HISTORICAL_SYNC_ENQUEUE',
    entityType: 'OrderSpreadsheetDestination',
    entityId: input.destinationId ?? undefined,
    storeId: input.storeId,
    afterData: { matched, enqueued, capped: matched > MAX_HISTORICAL_ORDERS },
  });
  return { matched, enqueued, capped: matched > MAX_HISTORICAL_ORDERS };
}
