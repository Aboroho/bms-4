import 'server-only';

import type { CourierStatus, OrderStatus, Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';

import { changeOrderStatus } from '@/features/orders/application/commands/change-order-status';
import { stockShortagesFor, stockShortagesForOrders, type StockShortage } from '@/features/orders/application/queries/order-detail';
import { allowedOrderTransitions, lineStatusHoldsReservation, MANUAL_ORDER_STATUSES, ORDER_STATUS_LABELS } from '@/features/orders/domain/status';

import { DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { can, hasStoreAccess } from '@/lib/auth/authorize';
import { assignedStoreIds } from '@/lib/auth/session';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Bulk order operations (spec 7.2).
 *
 * Two rules shape this module:
 *   1. Every selected order is validated before anything is written, and the
 *      preview reports exactly which orders are blocked and why.
 *   2. The operation is all-or-nothing: one blocked order rejects the whole
 *      submitted set. Nobody should discover after the fact that two thirds of
 *      their selection moved and the rest did not.
 */

export type BulkBlockReason = { orderId: string; code: string; reason: string; from: OrderStatus };

export type BulkPreview = {
  /** Statuses reachable from EVERY selected order, so the dropdown is safe. */
  reachable: OrderStatus[];
  eligible: Array<{ orderId: string; code: string; from: OrderStatus }>;
  blocked: BulkBlockReason[];
  /** Units that will be reserved or released by the move. */
  unitsToReserve: number;
  unitsToRelease: number;
  /** Units that leave Booked for Outgoing transit because the move is a dispatch. */
  unitsToDispatch: number;
  /** External courier calls the move implies (booking or cancelling a parcel). */
  courierCalls: number;
};

const STATUS_FLOW_LABEL = (status: OrderStatus) => ORDER_STATUS_LABELS[status] ?? status;

/** Statuses every selected order can reach without an override. */
const WORKFLOW_ONLY_BULK_TARGETS = new Set<OrderStatus>([
  'READY_TO_DISPATCH',
  'DELIVERED',
  'PARTIALLY_DELIVERED',
  'RETURN_PROCESSING',
  'RETURNED',
  'DAMAGED',
  'EXCHANGE_PROCESSING',
  'PARTIALLY_EXCHANGED',
  'EXCHANGED',
  'MIXED',
]);

const DERIVED_ONLY_BULK_TARGETS = new Set<OrderStatus>([
  'DELIVERED',
  'PARTIALLY_DELIVERED',
  'RETURN_PROCESSING',
  'RETURNED',
  'DAMAGED',
  'EXCHANGE_PROCESSING',
  'PARTIALLY_EXCHANGED',
  'EXCHANGED',
  'MIXED',
]);

const PRE_DISPATCH_LINE_STATUSES = new Set(['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH', 'PACKAGED']);

/** Header-only moves a bulk action may take; dispatch and booking have their own flows. */
/* Bulk actions only ever pick a manual (staff-chosen) target status. Dispatch,
 * delivery and the return/exchange statuses are derived from real events. */
const BULK_TARGETS = new Set<OrderStatus>(MANUAL_ORDER_STATUSES);

export function commonTargets(statuses: OrderStatus[]): OrderStatus[] {
  if (statuses.length === 0) return [];
  const [first, ...rest] = statuses;
  // Dispatch is a workflow action rather than a manual header edit, but it is
  // still bulk-applicable from Ready to dispatch or Packaged; other statuses
  // must not be mixed into the selected handoff set.
  const isBulkTarget = (status: OrderStatus) => BULK_TARGETS.has(status) || status === 'DISPATCHED';
  const mixesReadyAndPackaged = statuses.includes('READY_TO_DISPATCH') && statuses.includes('PACKAGED');
  const candidates = allowedOrderTransitions(first!).filter((status) =>
    status !== first && isBulkTarget(status) && !WORKFLOW_ONLY_BULK_TARGETS.has(status) && !(mixesReadyAndPackaged && status === 'DISPATCHED'),
  );
  return candidates.filter((status) => rest.every((from) => allowedOrderTransitions(from).includes(status)));
}

/**
 * Why a single order cannot take the target status. Returns null when it can.
 *
 * Cancellation is refused once the parcel has been dispatched: the goods are
 * physically out, so the honest paths are return processing or a courier
 * cancellation, not an internal status flip. Confirmation re-checks stock.
 */
async function blockReasonFor(
  order: {
    id: string;
    code: string;
    status: OrderStatus;
    storeId: string;
    isExchange: boolean;
    courierStatus: CourierStatus;
    readyParcelRackOutBatchId: string | null;
    consignment: { cancelledAt: Date | null } | null;
  },
  target: OrderStatus,
  override: boolean,
  allowStockOverride: boolean,
  preloadedShortages?: StockShortage[],
): Promise<string | null> {
  const from = order.status;
  if (from === 'PACKAGED' && target !== 'DISPATCHED' && !['ON_HOLD', 'PRE_ORDER', 'CANCELLED'].includes(target)) {
    return `${order.code} is Packaged; only dispatch, On hold, Pre-order, or cancellation is allowed.`;
  }
  if (from === 'CANCELLED' && order.isExchange) {
    return `${order.code}: cancelled exchange orders are view-only and cannot be changed.`;
  }
  if (override && target === 'DISPATCHED') {
    return `${order.code}: bulk Dispatch must use the stock-aware standard workflow, not the status-only override.`;
  }
  if (target === 'DISPATCHED' && !override) {
    /*
     * Dispatch is the physical handover, so it has the same preconditions as
     * the order workflow: the parcel is Ready to dispatch or Packaged and has
     * a live (not cancelled) courier booking. A bulk move cannot conjure either.
     */
    if (from !== 'READY_TO_DISPATCH' && from !== 'PACKAGED') {
      return `${order.code} is ${STATUS_FLOW_LABEL(from)}; only a Ready to dispatch or Packaged order can be dispatched.`;
    }
    if ((from === 'PACKAGED') !== Boolean(order.readyParcelRackOutBatchId)) {
      return `${order.code}: the Packaged status and Ready Parcel inventory reference do not match; contact an administrator before dispatch.`;
    }
    if (order.courierStatus === 'NOT_BOOKED' || !order.consignment) {
      return `${order.code}: book the courier before marking it dispatched.`;
    }
    if (order.consignment.cancelledAt || order.courierStatus === 'CANCELLED') {
      return `${order.code}: the courier booking was cancelled; book a live parcel before dispatching.`;
    }
  }
  if (target === 'READY_TO_DISPATCH') {
    return `${order.code}: Ready to Dispatch is reached through individual courier booking, never through a bulk status change.`;
  }
  if (target === 'DELIVERED' || target === 'PARTIALLY_DELIVERED') {
    return `${order.code}: record delivered quantities on the lines; delivery status is derived from those quantities.`;
  }
  if (from === 'DELIVERED' && target === 'EXCHANGE_PROCESSING') {
    return `${order.code}: initiate an exchange from the Exchange section so original quantities are linked.`;
  }
  if (DERIVED_ONLY_BULK_TARGETS.has(target)) {
    return `${order.code}: ${STATUS_FLOW_LABEL(target)} is derived from line quantities; use the delivery, return, or exchange workflow.`;
  }
  if (target === 'CANCELLED' && order.isExchange) {
    return `${order.code}: use the exchange cancellation workflow so linked original units and replacement stock are reconciled.`;
  }
  if (!override && WORKFLOW_ONLY_BULK_TARGETS.has(target)) {
    return `${order.code}: use the dedicated booking, delivery, return, or exchange workflow.`;
  }
  if (!override && target === 'CANCELLED' && ['DISPATCHED', 'DELIVERED', 'PARTIALLY_DELIVERED', 'RETURNED', 'RETURN_PROCESSING'].includes(from)) {
    return `${order.code} is ${STATUS_FLOW_LABEL(from)}; cancellation is not allowed after dispatch.`;
  }
  /*
   * §3.2: once a courier holds the parcel the order can never return to Pending
   * or Confirmed — including when reopening a cancelled order that keeps its
   * booking. On hold and Pre-order are the only pauses, and no override lifts it.
   */
  const booked = order.courierStatus !== 'NOT_BOOKED' || Boolean(order.consignment);
  if (booked && (target === 'PENDING' || target === 'CONFIRMED')) {
    return `${order.code} is booked with a courier and cannot return to Pending or Confirmed; use On hold or Pre-order instead.`;
  }
  const allowed = allowedOrderTransitions(from).includes(target);
  if (!allowed && !override) {
    return `${order.code} is ${STATUS_FLOW_LABEL(from)}; ${STATUS_FLOW_LABEL(target).toLowerCase()} is not an allowed next step.`;
  }
  const advancingPreOrder = from === 'PRE_ORDER' && !['PRE_ORDER', 'CANCELLED'].includes(target);
  if (advancingPreOrder || (!override && (target === 'CONFIRMED' || target === 'PRE_ORDER'))) {
    // The batch preview preloads shortages for the whole selection in one
    // availability read; the per-order query remains the fallback.
    const shortages = preloadedShortages ?? (await stockShortagesFor(order.id));
    if (advancingPreOrder && shortages.length > 0) {
      const details = shortages
        .map((line) => `${line.productTitle} (${line.sku}): required ${line.required}, available ${line.available}, short by ${line.shortBy}`)
        .join('; ');
      return `${order.code} cannot leave Pre-order until every active line has enough available stock. ${details}`;
    }
    if (shortages.length > 0 && !allowStockOverride && target !== from) {
      return `${order.code} has insufficient available stock: ${shortages
        .map((line) => `${line.sku} short by ${line.shortBy}`)
        .join('; ')}.`;
    }
  }
  return null;
}

/**
 * Line-by-line effects of forcing one order into an arbitrary status (spec 7.6).
 *
 * The override exists for the cases the workflow is too rigid for, so the
 * person taking it needs to see exactly which lines will move stock, in which
 * direction, and what happens to the courier before they commit.
 */
export async function overridePreview(orderId: string, target: OrderStatus): Promise<{
  code: string;
  from: OrderStatus;
  to: OrderStatus;
  stock: Array<{ sku: string; productTitle: string; quantity: number; effect: 'book' | 'release' | 'move-out' | 'none'; note: string }>;
  courier: string;
  settlement: string;
}> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      code: true,
      status: true,
      courierStatus: true,
      settlementStatus: true,
      consignment: { select: { id: true } },
      lines: { where: { status: { notIn: ['CANCELLED'] } }, orderBy: { position: 'asc' }, select: { sku: true, productTitle: true, quantity: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  const stock = order.lines.map((line) => ({
    sku: line.sku,
    productTitle: line.productTitle,
    quantity: line.quantity,
    effect: 'none' as const,
    note: 'No stock change — this is a status-only override',
  }));
  return {
    code: order.code,
    from: order.status,
    to: target,
    stock,
    courier: 'No courier action — this is a status-only override',
    settlement: 'Settlement unchanged',
  };
}

export async function previewBulkStatus(
  user: SessionUser,
  input: { orderIds: string[]; target: OrderStatus; override?: boolean },
): Promise<BulkPreview> {
  const orders = await prisma.order.findMany({
    where: { id: { in: input.orderIds } },
    select: {
      id: true,
      code: true,
      status: true,
      storeId: true,
      isExchange: true,
      courierStatus: true,
      readyParcelRackOutBatchId: true,
      consignment: { select: { cancelledAt: true } },
      lines: { select: { id: true, stockItemId: true, sku: true, productTitle: true, quantity: true, status: true } },
    },
  });
  const allowStockOverride = user.isSuperAdmin || can(user, 'orders.stock_override');
  const byId = new Map(orders.map((order) => [order.id, order]));

  /*
   * Batch-load stock shortages for every order this preview will actually
   * stock-check (mirrors the predicate inside `blockReasonFor`), instead of
   * two queries per order. This preview stays non-authoritative: execution
   * revalidates through the transition services inside their transactions.
   */
  const previewOverride = Boolean(input.override);
  const needsStockCheck = (status: OrderStatus) => {
    const advancingPreOrder = status === 'PRE_ORDER' && !['PRE_ORDER', 'CANCELLED'].includes(input.target);
    return advancingPreOrder || (!previewOverride && (input.target === 'CONFIRMED' || input.target === 'PRE_ORDER'));
  };
  const shortagesByOrder = await stockShortagesForOrders(
    orders
      .filter((order) => hasStoreAccess(user, order.storeId) && needsStockCheck(order.status))
      .map((order) => ({ id: order.id, storeId: order.storeId, lines: order.lines })),
  );

  const eligible: BulkPreview['eligible'] = [];
  const blocked: BulkBlockReason[] = [];
  const mixesReadyAndPackaged = input.target === 'DISPATCHED' &&
    orders.some((order) => order.status === 'READY_TO_DISPATCH') &&
    orders.some((order) => order.status === 'PACKAGED');

  for (const orderId of input.orderIds) {
    const order = byId.get(orderId);
    if (!order) {
      blocked.push({ orderId, code: orderId, reason: 'Order not found.', from: 'PENDING' });
      continue;
    }
    if (!hasStoreAccess(user, order.storeId)) {
      blocked.push({ orderId, code: order.code, reason: `You do not have access to ${order.code}'s store.`, from: order.status });
      continue;
    }
    const override = Boolean(input.override);
    const activeStatuses = order.lines.filter((line) => line.status !== 'CANCELLED').map((line) => line.status);
    let reason = await blockReasonFor(order, input.target, override, allowStockOverride, shortagesByOrder.get(order.id));
    if (mixesReadyAndPackaged) {
      reason = `${order.code}: Ready-to-dispatch and Packaged orders cannot be bulk-dispatched together. Split the selection by status.`;
    }
    const restoringCancelled = order.status === 'CANCELLED' && input.target === 'PENDING' &&
      order.lines.length > 0 && order.lines.every((line) => line.status === 'CANCELLED');
    if (!reason && activeStatuses.length === 0 && !restoringCancelled) {
      reason = `${order.code} has no active quantities eligible for this bulk status change.`;
    }
    if (!reason && activeStatuses.length > 0 && new Set(activeStatuses).size > 1) {
      reason = `${order.code} has mixed line quantity states; bulk status changes are blocked until the quantities are resolved individually.`;
    }
    const resetsToPreDispatch = ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH'].includes(input.target);
    if (!reason && resetsToPreDispatch && !restoringCancelled &&
      activeStatuses.some((status) => !PRE_DISPATCH_LINE_STATUSES.has(status))) {
      reason = `${order.code} has delivered, dispatched, return, damage, or exchange quantities; use a quantity workflow instead of a bulk header change.`;
    }
    if (!reason && input.target === 'DISPATCHED') {
      const expectedLineStatus = order.status === 'PACKAGED' ? 'PACKAGED' : 'READY_TO_DISPATCH';
      if (activeStatuses.length === 0 || activeStatuses.some((status) => status !== expectedLineStatus)) {
        reason = `${order.code} contains mixed or non-dispatchable line quantities; resolve them in the order workflow first.`;
      }
    }
    if (!reason && input.target === 'CANCELLED' && !override) {
      if (activeStatuses.length === 0 || activeStatuses.some((status) => !PRE_DISPATCH_LINE_STATUSES.has(status))) {
        reason = `${order.code} has line quantities outside the cancellable pre-dispatch states.`;
      }
    }
    if (reason) blocked.push({ orderId: order.id, code: order.code, reason, from: order.status });
    else eligible.push({ orderId: order.id, code: order.code, from: order.status });
  }

  // Consequences, computed only from orders that will actually change.
  let unitsToReserve = 0;
  let unitsToRelease = 0;
  let unitsToDispatch = 0;
  let courierCalls = 0;
  for (const entry of eligible) {
    const order = byId.get(entry.orderId)!;
    const units = order.lines.filter((line) => line.status !== 'CANCELLED').reduce((total, line) => total + line.quantity, 0);
    // Reservation follows the line statuses, so weigh the units that actually
    // hold stock now against what the target will hold afterwards.
    const heldNow = order.lines
      .filter((line) => lineStatusHoldsReservation(line.status))
      .reduce((total, line) => total + line.quantity, 0);
    const targetHolds = input.target === 'PENDING' || input.target === 'CONFIRMED';
    const heldAfter = targetHolds ? units : 0;
    if (heldAfter > heldNow) unitsToReserve += heldAfter - heldNow;
    // Dispatch now posts Booked → Outgoing transit for both Ready and Packaged
    // lines. Packaged stock was physically removed from racks earlier, so its
    // handoff suppresses only the duplicate rack-pending projection.
    if (input.target === 'DISPATCHED') {
      unitsToDispatch += units;
    } else if (heldNow > heldAfter) {
      unitsToRelease += heldNow - heldAfter;
    }
    // Booking/cancelling consignments is an external call, surfaced as a warning.
    if (input.target === 'READY_TO_DISPATCH' || (input.target === 'CANCELLED' && order.courierStatus !== 'NOT_BOOKED')) courierCalls += 1;
  }

  const statuses = orders.map((order) => order.status);
  return {
    reachable: commonTargets(statuses),
    eligible,
    blocked,
    unitsToReserve,
    unitsToRelease,
    unitsToDispatch,
    courierCalls,
  };
}

export type BulkResult = {
  updated: Array<{ orderId: string; code: string }>;
  failed: Array<{ orderId: string; code: string; reason: string }>;
};

/**
 * Applies the target status to the whole selection, or to none of it (spec 7.2).
 *
 * Eligibility is re-checked here, at execution time, not trusted from the
 * preview the client saw earlier: a selection that has gone stale since the
 * preview is refused before a single row moves. Each order still uses the same
 * service the detail page uses, so stock, history and activity stay identical.
 */
export async function bulkChangeStatus(
  user: SessionUser,
  input: { orderIds: string[]; target: OrderStatus; reason?: string | null; override?: boolean; confirmRackOutWarning?: boolean },
): Promise<BulkResult> {
  const preview = await previewBulkStatus(user, input);

  /*
   * All-or-nothing (spec 7.2): a selection that mixes eligible and blocked
   * orders is refused outright, so a partly-applied bulk move cannot happen.
   * The message names the offending orders with the same reasons the preview
   * showed — it never exposes an order the caller could not already see.
   */
  if (input.orderIds.length > 0 && preview.blocked.length > 0) {
    const sample = preview.blocked.slice(0, 5).map((entry) => entry.reason).join(' ');
    const remainder = preview.blocked.length > 5 ? ` (+${preview.blocked.length - 5} more)` : '';
    throw new DomainError(
      `No orders were changed: ${preview.blocked.length} of ${input.orderIds.length} selected orders cannot take this action. ${sample}${remainder}`,
      'BULK_INELIGIBLE',
    );
  }

  // The service's own reason requirements, checked before anything is written
  // so a missing reason can never stop the run halfway through the selection.
  const reasonText = input.reason?.trim() ?? '';
  if (input.target === 'CANCELLED' && reasonText.length < 5) {
    throw new ValidationError('A cancellation reason of at least 5 characters is required.', { reason: ['Required'] });
  }
  if (input.override && reasonText.length < 5) {
    throw new ValidationError('An override reason of at least 5 characters is required.', { reason: ['Required'] });
  }

  if (input.target === 'DISPATCHED' && preview.eligible.some((entry) => entry.from === 'READY_TO_DISPATCH') && !input.confirmRackOutWarning) {
    throw new DomainError('Confirm the rack-out warning before bulk-dispatching Ready-to-dispatch orders.', 'RACK_OUT_CONFIRMATION_REQUIRED');
  }
  const updated: BulkResult['updated'] = [];
  const failed: BulkResult['failed'] = []; // Any blocked order already rejected the whole set above.

  for (const entry of preview.eligible) {
    try {
      await changeOrderStatus(user, {
        orderId: entry.orderId,
        status: input.target,
        reason: input.reason ?? null,
        override: Boolean(input.override),
        confirmRackOutWarning: Boolean(input.confirmRackOutWarning),
      });
      updated.push({ orderId: entry.orderId, code: entry.code });
    } catch (error) {
      failed.push({
        orderId: entry.orderId,
        code: entry.code,
        reason: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  return { updated, failed };
}

/**
 * Bulk courier booking (spec 7.2 / section 8).
 *
 * Each order is booked through the same `bookConsignment` path as the detail
 * page, so consignment records, provider payloads and courier flags stay in
 * one place. One order that cannot be booked rejects the whole selection
 * before any provider is called.
 */
export async function bulkBookCourier(
  user: SessionUser,
  input: { orderIds: string[]; provider?: string; consignmentIds?: Record<string, string | null | undefined> },
): Promise<BulkResult> {
  const { bookConsignmentsBulk } = await import('@/features/courier/server');
  return bookConsignmentsBulk(user, input.orderIds, input.provider, input.consignmentIds);
}



/*
 * Status-wide actions ("Mark all as confirmed", "Send all to courier",
 * "Mark all as dispatched").
 *
 * These are deliberately UNLIKE the selected-order bulk actions above: they
 * act on every matching order in the caller's authorized store scope — not
 * the current page, not the selection, and not any list filter (search,
 * district, dates…). The status filter only decides whether an action is
 * relevant on screen; it never narrows the candidate query.
 *
 * Processing is sequential and resumable by cursor: batches are fetched by
 * ascending id (so orders leaving the candidate status mid-run are never
 * revisited or skipped), each order goes through the existing transition /
 * booking service, failures are collected instead of aborting the run, and
 * orders that left the source status concurrently are reported as skipped.
 * There is no artificial candidate cap — memory stays bounded by batch size
 * regardless of how many orders match.
 */
export type StatusWideResult = {
  updated: Array<{ orderId: string; code: string }>;
  failed: Array<{ orderId: string; code: string; reason: string }>;
  skipped: Array<{ orderId: string; code: string; reason: string }>;
};

const STATUS_WIDE_CHUNK = 100;

/** The stores a status-wide action may touch: the caller's assignments, resolved here — never from the browser. Super admins see every store. */
function statusWideStoreCondition(user: SessionUser): Prisma.OrderWhereInput | null {
  if (user.isSuperAdmin) return null;
  const ids = assignedStoreIds(user);
  return { storeId: { in: ids.length ? ids : ['__none__'] } };
}

function statusWideWhere(user: SessionUser, statuses: OrderStatus[], extra?: Prisma.OrderWhereInput): Prisma.OrderWhereInput {
  const conditions: Prisma.OrderWhereInput[] = [{ status: { in: statuses } }];
  const scope = statusWideStoreCondition(user);
  if (scope) conditions.push(scope);
  if (extra) conditions.push(extra);
  return { AND: conditions };
}

/**
 * Independent status-wide candidate counts for the toolbar buttons — computed
 * from store scope alone, never from the current list filters or page totals.
 * `confirmedBookable` counts Confirmed orders with no consignment yet (the
 * courier candidates); the dispatch sources are counted separately so the
 * button can show their combined total.
 */
export async function statusWideCounts(user: SessionUser): Promise<{
  pending: number;
  confirmedBookable: number;
  readyToDispatch: number;
  packaged: number;
}> {
  const scope = statusWideStoreCondition(user);
  const scoped = (extra: Prisma.OrderWhereInput): Prisma.OrderWhereInput =>
    scope ? { AND: [scope, extra] } : extra;
  const [grouped, confirmedBookable] = await Promise.all([
    prisma.order.groupBy({
      by: ['status'],
      where: scoped({ status: { in: ['PENDING', 'READY_TO_DISPATCH', 'PACKAGED'] } }),
      _count: { _all: true },
    }),
    prisma.order.count({ where: scoped({ status: 'CONFIRMED', consignment: { is: null } }) }),
  ]);
  const byStatus = new Map(grouped.map((row) => [row.status, row._count._all]));
  return {
    pending: byStatus.get('PENDING') ?? 0,
    confirmedBookable,
    readyToDispatch: byStatus.get('READY_TO_DISPATCH') ?? 0,
    packaged: byStatus.get('PACKAGED') ?? 0,
  };
}

/** One cursor batch of status-wide candidates, oldest id first. */
async function statusWideBatch(
  user: SessionUser,
  statuses: OrderStatus[],
  afterId: string | null,
  extra?: Prisma.OrderWhereInput,
): Promise<Array<{ id: string; code: string }>> {
  return prisma.order.findMany({
    where: statusWideWhere(user, statuses, {
      AND: [extra ?? {}, ...(afterId ? [{ id: { gt: afterId } }] : [])],
    }),
    select: { id: true, code: true },
    orderBy: { id: 'asc' },
    take: STATUS_WIDE_CHUNK,
  });
}

/**
 * Sequential per-order status transitions for a status-wide action. Every
 * order re-enters the existing transition service, which re-checks status,
 * store permission and eligibility at execution time; a failure is recorded
 * and processing continues with the next order.
 */
async function runStatusWideTransitions(
  user: SessionUser,
  sourceStatuses: OrderStatus[],
  target: OrderStatus,
): Promise<StatusWideResult> {
  const result: StatusWideResult = { updated: [], failed: [], skipped: [] };
  let cursor: string | null = null;
  for (;;) {
    const batch = await statusWideBatch(user, sourceStatuses, cursor);
    if (batch.length === 0) break;
    for (const candidate of batch) {
      try {
        /*
         * Dispatching a Ready-to-dispatch order creates pending rack-out work;
         * the standard workflow insists a human acknowledged that warning.
         * The sweep's confirmation dialog is that acknowledgement (its copy
         * states exactly this), so the flag is passed here — every other
         * dispatch validation still runs inside the workflow.
         */
        await changeOrderStatus(user, {
          orderId: candidate.id,
          status: target,
          ...(target === 'DISPATCHED' ? { confirmRackOutWarning: true } : {}),
        });
        result.updated.push({ orderId: candidate.id, code: candidate.code });
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'The transition failed.';
        const current = await prisma.order.findUnique({
          where: { id: candidate.id },
          select: { status: true, code: true },
        });
        if (current && !sourceStatuses.includes(current.status)) {
          result.skipped.push({ orderId: candidate.id, code: current.code, reason: `No longer ${sourceStatuses.join('/')} (${current.status}); ${reason}` });
        } else {
          result.failed.push({ orderId: candidate.id, code: candidate.code, reason });
        }
      }
    }
    cursor = batch[batch.length - 1]!.id;
    if (batch.length < STATUS_WIDE_CHUNK) break;
  }
  return result;
}

/** "Mark all as confirmed": every Pending order in scope through the normal stock-checked transition. */
export async function bulkMarkAllConfirmed(user: SessionUser): Promise<StatusWideResult> {
  return runStatusWideTransitions(user, ['PENDING'], 'CONFIRMED');
}

/**
 * "Mark all as dispatched": every Ready-to-dispatch AND Packaged order in
 * scope through the standard dispatch transition. The dispatch service keeps
 * the physical difference: Ready-to-dispatch orders follow normal rack-out
 * behaviour, Packaged orders (already racked out by Ready Parcel) never rack
 * out twice.
 */
export async function bulkMarkAllDispatched(user: SessionUser): Promise<StatusWideResult> {
  return runStatusWideTransitions(user, ['READY_TO_DISPATCH', 'PACKAGED'], 'DISPATCHED');
}

/**
 * "Send all to courier": every Confirmed order without a consignment in
 * scope, booked through the provider BULK endpoint in chunks. Orders that
 * fail preparation or booking are reported per order; the run continues.
 *
 * When explicit `orderIds` are given (the v1 API subset form), only those
 * orders are processed — each is first proven to be inside the same
 * status-wide candidate scope, and naming an order outside it refuses the
 * request outright, exactly as the scope guard has always behaved.
 */
export async function bulkBookAllConfirmed(
  user: SessionUser,
  input: {
    provider?: string;
    orderIds?: string[];
    consignmentIds?: Record<string, string | null | undefined>;
  } = {},
): Promise<StatusWideResult> {
  const { bookConsignmentsBulk } = await import('@/features/courier/server');
  const result: StatusWideResult = { updated: [], failed: [], skipped: [] };

  const bookChunk = async (chunk: Array<{ id: string; code: string }>) => {
    if (chunk.length === 0) return;
    const outcome = await bookConsignmentsBulk(
      user,
      chunk.map((row) => row.id),
      input.provider,
      input.consignmentIds,
      { requireBulk: true, continueOnIneligible: true },
    );
    result.updated.push(...outcome.updated);
    result.failed.push(...outcome.failed);
  };

  if (input.orderIds && input.orderIds.length > 0) {
    const requestedIds = [...new Set(input.orderIds)];
    const candidates = await prisma.order.findMany({
      where: statusWideWhere(user, ['CONFIRMED'], {
        AND: [{ consignment: { is: null } }, { id: { in: requestedIds } }],
      }),
      select: { id: true, code: true },
      orderBy: { id: 'asc' },
    });
    const eligibleIds = new Set(candidates.map((candidate) => candidate.id));
    const outsideScope = requestedIds.filter((orderId) => !eligibleIds.has(orderId));
    if (outsideScope.length > 0) {
      throw new DomainError(
        `No parcels were booked: ${outsideScope.length} of ${requestedIds.length} requested orders are not Confirmed orders without a parcel in your store scope. Refresh the list and try again.`,
        'BULK_COURIER_SCOPE',
      );
    }
    for (let index = 0; index < candidates.length; index += STATUS_WIDE_CHUNK) {
      await bookChunk(candidates.slice(index, index + STATUS_WIDE_CHUNK));
    }
    return result;
  }

  let cursor: string | null = null;
  for (;;) {
    const batch = await statusWideBatch(user, ['CONFIRMED'], cursor, { consignment: { is: null } });
    if (batch.length === 0) break;
    await bookChunk(batch);
    cursor = batch[batch.length - 1]!.id;
    if (batch.length < STATUS_WIDE_CHUNK) break;
  }
  return result;
}


/** Statuses present in a selection, for the dialog's dropdown. */
export async function selectionStatuses(orderIds: string[]): Promise<OrderStatus[]> {
  const rows = await prisma.order.findMany({ where: { id: { in: orderIds } }, select: { status: true } });
  return [...new Set(rows.map((row) => row.status))];
}
