import 'server-only';

import type { CourierStatus, OrderStatus, Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';

import { changeOrderStatus } from '@/features/orders/application/commands/change-order-status';
import { stockShortagesFor } from '@/features/orders/application/queries/order-detail';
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
    const shortages = await stockShortagesFor(order.id);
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
      lines: { select: { quantity: true, status: true } },
    },
  });
  const allowStockOverride = user.isSuperAdmin || can(user, 'orders.stock_override');
  const byId = new Map(orders.map((order) => [order.id, order]));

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
    let reason = await blockReasonFor(order, input.target, override, allowStockOverride);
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

/** Filters shared by the candidate preview and the "send all" action. */
type ConfirmedCourierCandidatesInput = {
  storeId: string | null;
  filters?: { q?: string; from?: string; to?: string; district?: string };
  limit?: number;
};

function confirmedCourierConditions(user: SessionUser, input: ConfirmedCourierCandidatesInput): Prisma.OrderWhereInput[] {
  const conditions: Prisma.OrderWhereInput[] = [{ status: 'CONFIRMED' }, { consignment: { is: null } }];
  if (input.storeId) conditions.push({ storeId: input.storeId });
  if (!user.isSuperAdmin) conditions.push({ storeId: { in: assignedStoreIds(user).length ? assignedStoreIds(user) : ['__none__'] } });
  if (input.filters?.q) {
    const q = input.filters.q;
    conditions.push({
      OR: [
        { code: { contains: q, mode: 'insensitive' } },
        { customerName: { contains: q, mode: 'insensitive' } },
        { customerPhone: { contains: q, mode: 'insensitive' } },
      ],
    });
  }
  if (input.filters?.district) conditions.push({ deliveryDistrict: input.filters.district });
  return conditions;
}

/** Returns the exact bounded list shown before the "send all" courier action. */
export async function confirmedCourierCandidates(
  user: SessionUser,
  input: ConfirmedCourierCandidatesInput,
): Promise<Array<{ id: string; code: string }>> {
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 200);
  return prisma.order.findMany({
    where: { AND: confirmedCourierConditions(user, input) },
    select: { id: true, code: true },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });
}

/**
 * Books every confirmed order that has no consignment yet.
 *
 * This is the "send all to courier" shortcut: confirming an order and booking its
 * parcel are usually the same thought, and doing it one row at a time is how
 * orders end up sitting in Confirmed past the day's pickup. The scope is bounded
 * on purpose — the caller's store access, plus any filter the list is showing —
 * so it can never sweep another branch's orders.
 *
 * The client list is never proof of anything: the eligible Confirmed scope is
 * rebuilt here from the caller's stores and filters, and a request naming an
 * order outside that scope is refused outright rather than quietly narrowed.
 */
export async function bulkBookAllConfirmed(
  user: SessionUser,
  input: ConfirmedCourierCandidatesInput & {
    provider?: string;
    orderIds?: string[];
    consignmentIds?: Record<string, string | null | undefined>;
  },
): Promise<BulkResult> {
  if (input.orderIds) {
    const candidates = await confirmedCourierCandidates(user, input);
    const eligibleIds = new Set(candidates.map((candidate) => candidate.id));
    const requestedIds = [...new Set(input.orderIds)];
    const outsideScope = requestedIds.filter((orderId) => !eligibleIds.has(orderId));
    if (outsideScope.length > 0) {
      throw new DomainError(
        `No parcels were booked: ${outsideScope.length} of ${requestedIds.length} requested orders are not in the eligible Confirmed list for the current filters. Refresh the list and try again.`,
        'BULK_COURIER_SCOPE',
      );
    }
    return requestedIds.length > 0
      ? await bulkBookCourier(user, {
          orderIds: requestedIds,
          provider: input.provider,
          consignmentIds: input.consignmentIds,
        })
      : { updated: [], failed: [] };
  }
  const candidates = await confirmedCourierCandidates(user, input);
  if (candidates.length === 0) return { updated: [], failed: [] };
  return bulkBookCourier(user, {
    orderIds: candidates.map((row) => row.id),
    provider: input.provider,
    consignmentIds: input.consignmentIds,
  });
}

/** Statuses present in a selection, for the dialog's dropdown. */
export async function selectionStatuses(orderIds: string[]): Promise<OrderStatus[]> {
  const rows = await prisma.order.findMany({ where: { id: { in: orderIds } }, select: { status: true } });
  return [...new Set(rows.map((row) => row.status))];
}

/*
 * Filter-wide sweeps ("Mark all as confirmed" / "Mark all as dispatched").
 *
 * Like the courier sweep above, the eligible set is rebuilt here from the
 * caller's store scope and the list filters the action accepts — the client
 * list is never proof. The set is bounded (first 200 by creation), fully
 * previewed with the same eligibility rules as a selection bulk change, and
 * applied through `bulkChangeStatus`, so a single ineligible order refuses
 * the whole sweep before anything is written and every order still moves
 * through the same transition service as the detail page.
 */
export type StatusSweepInput = {
  storeId?: string | null;
  filters?: { q?: string; district?: string };
  limit?: number;
};

export type StatusSweepPreview = {
  /** Orders in the bounded sweep scope. */
  total: number;
  eligibleCount: number;
  /** First few blockers with reasons; the full sweep is refused while any exist. */
  blocked: Array<{ code: string; reason: string }>;
  blockedCount: number;
};

function statusSweepConditions(
  user: SessionUser,
  status: 'PENDING' | 'PACKAGED',
  input: StatusSweepInput,
): Prisma.OrderWhereInput[] {
  const conditions: Prisma.OrderWhereInput[] = [{ status }];
  if (input.storeId) conditions.push({ storeId: input.storeId });
  if (!user.isSuperAdmin) conditions.push({ storeId: { in: assignedStoreIds(user).length ? assignedStoreIds(user) : ['__none__'] } });
  if (input.filters?.q) {
    const q = input.filters.q;
    conditions.push({
      OR: [
        { code: { contains: q, mode: 'insensitive' } },
        { customerName: { contains: q, mode: 'insensitive' } },
        { customerPhone: { contains: q, mode: 'insensitive' } },
      ],
    });
  }
  if (input.filters?.district) conditions.push({ deliveryDistrict: input.filters.district });
  return conditions;
}

/** The bounded candidate list a sweep would act on, oldest first. */
export async function statusSweepCandidates(
  user: SessionUser,
  status: 'PENDING' | 'PACKAGED',
  input: StatusSweepInput,
): Promise<Array<{ id: string; code: string }>> {
  const limit = Math.min(Math.max(input.limit ?? 200, 1), 200);
  return prisma.order.findMany({
    where: { AND: statusSweepConditions(user, status, input) },
    select: { id: true, code: true },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });
}

/**
 * Validates the whole bounded sweep before anything is written, using the
 * same preview as the selection bulk dialog. The sweep is all-or-nothing:
 * while `blockedCount > 0` the apply action refuses the set outright.
 */
export async function previewStatusSweep(
  user: SessionUser,
  status: 'PENDING' | 'PACKAGED',
  target: OrderStatus,
  input: StatusSweepInput,
): Promise<StatusSweepPreview> {
  const candidates = await statusSweepCandidates(user, status, input);
  if (candidates.length === 0) return { total: 0, eligibleCount: 0, blocked: [], blockedCount: 0 };
  const preview = await previewBulkStatus(user, {
    orderIds: candidates.map((candidate) => candidate.id),
    target,
  });
  return {
    total: candidates.length,
    eligibleCount: preview.eligible.length,
    blocked: preview.blocked.slice(0, 5).map((entry) => ({ code: entry.code, reason: entry.reason })),
    blockedCount: preview.blocked.length,
  };
}

/** "Mark all as confirmed" for the Pending filter: every in-scope Pending order, validated as one set. */
export async function bulkMarkAllConfirmed(user: SessionUser, input: StatusSweepInput): Promise<BulkResult> {
  const candidates = await statusSweepCandidates(user, 'PENDING', input);
  if (candidates.length === 0) return { updated: [], failed: [] };
  return bulkChangeStatus(user, { orderIds: candidates.map((candidate) => candidate.id), target: 'CONFIRMED' });
}

/**
 * "Mark all as dispatched" for the Packaged filter. Packaged orders were
 * physically racked out by Ready Parcel confirmation; dispatching them here
 * goes through the standard dispatch service, which suppresses any duplicate
 * rack-out for those orders.
 */
export async function bulkMarkAllDispatched(user: SessionUser, input: StatusSweepInput): Promise<BulkResult> {
  const candidates = await statusSweepCandidates(user, 'PACKAGED', input);
  if (candidates.length === 0) return { updated: [], failed: [] };
  return bulkChangeStatus(user, { orderIds: candidates.map((candidate) => candidate.id), target: 'DISPATCHED' });
}
