import 'server-only';

import { cookies } from 'next/headers';
import type { BulkOperationCandidateState, BulkOperationType, CourierStatus, OrderStatus, Prisma } from '@prisma/client';
import { Prisma as PrismaNS } from '@prisma/client';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';

import { ORDER_SEQUENCE_ORDER_BY } from '@/features/orders/domain/order-sequence';

import { changeOrderStatus } from '@/features/orders/application/commands/change-order-status';
import { stockShortagesFor, stockShortagesForOrders, type StockShortage } from '@/features/orders/application/queries/order-detail';
import { allowedOrderTransitions, lineStatusHoldsReservation, MANUAL_ORDER_STATUSES, ORDER_STATUS_LABELS } from '@/features/orders/domain/status';

import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { can, hasStoreAccess } from '@/lib/auth/authorize';
import { ACTIVE_STORE_COOKIE_NAME, assignedStoreIds } from '@/lib/auth/session';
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
  /** Courier outcomes that are neither booked nor safely retryable (selected-order booking only). */
  unknown?: Array<{ orderId: string; code: string; reason: string }>;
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
  /*
   * All-or-nothing at execution time too (spec 7.2): every selected order runs
   * through the existing transition service inside ONE database transaction.
   * Eligibility was rechecked by the preview above and is revalidated again
   * inside each order's transition; if any order fails there, the transaction
   * rolls back and no order in the selection changes. This is deliberately
   * unlike status-wide sweeps and courier booking, where per-order outcomes
   * are independent by design.
   */
  await withTransaction(async (tx) => {
    for (const entry of preview.eligible) {
      await changeOrderStatus(user, {
        orderId: entry.orderId,
        status: input.target,
        reason: input.reason ?? null,
        override: Boolean(input.override),
        confirmRackOutWarning: Boolean(input.confirmRackOutWarning),
      }, tx);
    }
  });

  return {
    updated: preview.eligible.map((entry) => ({ orderId: entry.orderId, code: entry.code })),
    failed: [],
  };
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
  /*
   * The checkbox order never reaches the courier: the server resolves the
   * selected set into the canonical order sequence (createdAt asc, orderDate
   * asc, id asc) BEFORE any booking preparation or submission. Ids that do
   * not resolve to an order keep their place at the end of the sequence so
   * the booking service still reports them as failures, exactly as before.
   */
  const found = await prisma.order.findMany({
    where: { id: { in: input.orderIds } },
    select: { id: true },
    orderBy: ORDER_SEQUENCE_ORDER_BY,
  });
  const foundIds = new Set(found.map((order) => order.id));
  const sequenced = [...found.map((order) => order.id), ...input.orderIds.filter((orderId) => !foundIds.has(orderId))];
  const { bookConsignmentsBulk } = await import('@/features/courier/server');
  return bookConsignmentsBulk(user, sequenced, input.provider, input.consignmentIds);
}



/*
 * Status-wide actions ("Mark all as confirmed", "Send all to courier",
 * "Mark all as dispatched").
 *
 * These are deliberately UNLIKE the selected-order bulk actions above: they
 * act on every matching order in the caller's *selected* store scope — not
 * the current page, not the selection, and not any list filter (search,
 * district, dates…). The status filter only decides whether an action is
 * relevant on screen; it never narrows the candidate query.
 *
 * Store scope follows the canonical store-context rules (`getStoreContext`):
 * a specific selected store means only that store; Super Administrators get
 * every active, non-deleted store only when they explicitly selected All
 * Stores; a regular user never operates across all assigned stores just
 * because they hold roles there. The same resolved scope feeds the toolbar
 * counts, the candidate queries and processing, and it is frozen onto the
 * durable operation record at creation.
 *
 * Operations are durable and resumable: creation snapshots the candidate
 * ids into BulkOperationCandidate rows; processing claims bounded chunks
 * (PROCESSING with a lease timestamp), settles each candidate independently
 * through the existing transition/booking services, and persists progress
 * incrementally. A page refresh or a dropped request loses nothing — the
 * client creates the operation, then drives bounded process requests until
 * the persisted counts say it is complete. There is no worker claiming
 * background execution; none exists in this codebase.
 */
export type StatusWideResult = {
  updated: Array<{ orderId: string; code: string }>;
  failed: Array<{ orderId: string; code: string; reason: string }>;
  skipped: Array<{ orderId: string; code: string; reason: string }>;
  /** External outcomes that can neither be confirmed nor safely retried without reconciliation (courier timeouts, ambiguous results). */
  unknown: Array<{ orderId: string; code: string; reason: string }>;
};

export type StatusWideScope = {
  /** Concrete store ids in scope (already restricted to active, non-deleted stores). */
  storeIds: string[];
  /** The single selected store, or null for an explicit All Stores selection. */
  storeId: string | null;
  isAllStores: boolean;
};

const STATUS_WIDE_CHUNK = 100;
/** A PROCESSING claim older than this is treated as abandoned by a dead request and becomes claimable again. */
const CLAIM_LEASE_MS = 15 * 60 * 1000;

/**
 * Resolves the store scope a status-wide action may touch, mirroring
 * `getStoreContext`: the header selection (cookie) wins when it is concrete
 * and permitted, Super Administrators aggregate only on an explicit All
 * Stores selection, and regular users are pinned to their one selected
 * store. Inactive and deleted stores never enter the scope. Session users
 * built outside a request (tests, API actors) fall back to `activeStoreId`.
 */
export async function resolveStatusWideScope(user: SessionUser): Promise<StatusWideScope> {
  const activeStores = await prisma.store.findMany({
    where: { isActive: true, deletedAt: null },
    select: { id: true },
  });
  const activeIds = activeStores.map((store) => store.id);
  const activeSet = new Set(activeIds);

  let requested: string | null = null;
  try {
    requested = (await cookies()).get(ACTIVE_STORE_COOKIE_NAME)?.value ?? null;
  } catch {
    requested = null;
  }

  if (user.isSuperAdmin) {
    if (requested === 'all' || user.activeStoreId === 'all') {
      return { storeIds: activeIds, storeId: null, isAllStores: true };
    }
    const selected = requested && activeSet.has(requested)
      ? requested
      : user.activeStoreId && activeSet.has(user.activeStoreId)
        ? user.activeStoreId
        : null;
    if (selected) return { storeIds: [selected], storeId: selected, isAllStores: false };
    // No concrete selection resolves to the explicit All Stores aggregate,
    // exactly as `getStoreContext` reports it for the header switcher.
    return { storeIds: activeIds, storeId: null, isAllStores: true };
  }

  const assignedActive = assignedStoreIds(user).filter((id) => activeSet.has(id));
  const selected = (requested && assignedActive.includes(requested) ? requested : null)
    ?? (user.activeStoreId && assignedActive.includes(user.activeStoreId) ? user.activeStoreId : null)
    ?? assignedActive[0]
    ?? null;
  return selected
    ? { storeIds: [selected], storeId: selected, isAllStores: false }
    : { storeIds: [], storeId: null, isAllStores: false };
}

function scopeWhere(storeIds: string[]): Prisma.OrderWhereInput {
  return { storeId: { in: storeIds.length > 0 ? storeIds : ['__none__'] } };
}

function statusWideWhereForScope(
  storeIds: string[],
  statuses: OrderStatus[],
  extra?: Prisma.OrderWhereInput,
): Prisma.OrderWhereInput {
  const conditions: Prisma.OrderWhereInput[] = [{ status: { in: statuses } }, scopeWhere(storeIds)];
  if (extra) conditions.push(extra);
  return { AND: conditions };
}

/**
 * Independent status-wide candidate counts for the toolbar buttons — computed
 * from the resolved selected-store scope alone, never from the current list
 * filters or page totals. `confirmedBookable` counts Confirmed orders with
 * no consignment yet (the courier candidates). The dispatch count covers
 * Packaged orders only: "Mark all as dispatched" never touches
 * Ready-to-dispatch orders (those dispatch individually through the normal
 * status workflow, which confirms the rack-out warning first).
 */
export async function statusWideCounts(user: SessionUser): Promise<{
  pending: number;
  confirmedBookable: number;
  packaged: number;
}> {
  const scope = await resolveStatusWideScope(user);
  const scoped = (extra: Prisma.OrderWhereInput): Prisma.OrderWhereInput => ({ AND: [scopeWhere(scope.storeIds), extra] });
  const [grouped, confirmedBookable] = await Promise.all([
    prisma.order.groupBy({
      by: ['status'],
      where: scoped({ status: { in: ['PENDING', 'PACKAGED'] } }),
      _count: { _all: true },
    }),
    prisma.order.count({ where: scoped({ status: 'CONFIRMED', consignment: { is: null } }) }),
  ]);
  const byStatus = new Map(grouped.map((row) => [row.status, row._count._all]));
  return {
    pending: byStatus.get('PENDING') ?? 0,
    confirmedBookable,
    packaged: byStatus.get('PACKAGED') ?? 0,
  };
}

export type BulkOperationSummary = {
  id: string;
  type: BulkOperationType;
  status: string;
  storeId: string | null;
  isAllStores: boolean;
  provider: string | null;
  candidateCount: number;
  successCount: number;
  failureCount: number;
  skippedCount: number;
  unknownCount: number;
  remainingCount: number;
  createdAt: string;
  completedAt: string | null;
};

function operationSummary(operation: {
  id: string;
  type: BulkOperationType;
  status: string;
  storeId: string | null;
  candidateCount: number;
  successCount: number;
  failureCount: number;
  skippedCount: number;
  unknownCount: number;
  provider: string | null;
  createdAt: Date;
  completedAt: Date | null;
}): BulkOperationSummary {
  const summary: BulkOperationSummary = {
    id: operation.id,
    type: operation.type,
    status: operation.status,
    storeId: operation.storeId,
    isAllStores: operation.storeId === null,
    provider: operation.provider,
    candidateCount: operation.candidateCount,
    successCount: operation.successCount,
    failureCount: operation.failureCount,
    skippedCount: operation.skippedCount,
    unknownCount: operation.unknownCount,
    remainingCount: operation.candidateCount - operation.successCount - operation.failureCount - operation.skippedCount - operation.unknownCount,
    createdAt: operation.createdAt.toISOString(),
    completedAt: operation.completedAt?.toISOString() ?? null,
  };
  return summary;
}

async function assertOperationAccess(user: SessionUser, operationId: string) {
  const operation = await prisma.bulkOperation.findUnique({ where: { id: operationId } });
  if (!operation) throw new NotFoundError('Bulk operation');
  if (!user.isSuperAdmin && operation.initiatedById !== user.id) {
    throw new ForbiddenError('This bulk operation belongs to another user.');
  }
  return operation;
}

/**
 * Creates a durable status-wide operation and freezes its candidate
 * snapshot. Candidate membership is decided HERE, once: orders entering the
 * source status afterwards never join, and orders leaving it are revalidated
 * (and skipped with a reason) at processing time.
 *
 * Selection is explicit and never inferred from an absent/empty list:
 *
 * - `orderIds` — exactly this set (or a validation/scope error; nothing is
 *   processed when any requested order sits outside the caller's store scope
 *   or has left the source status).
 * - `deselectedOrderIds` — every eligible order in scope MINUS this set; the
 *   representation the preview dialogs use for large sweeps so the submitted
 *   payload stays proportional to what the user unchecked, not to the set.
 * - neither — the whole eligible set in scope (the classic sweep).
 *
 * Courier operations in the no-selection mode also snapshot Confirmed orders
 * that already carry a consignment without having transitioned — those are
 * pre-settled UNKNOWN so they surface for reconciliation instead of silently
 * disappearing or being booked again.
 */
export async function createStatusWideOperation(
  user: SessionUser,
  type: BulkOperationType,
  options: {
    provider?: string;
    consignmentIds?: Record<string, string | null | undefined>;
    /** Explicit selected set (never inferred from an empty/absent list). */
    orderIds?: string[];
    /** All eligible orders in scope minus this deselected set. */
    deselectedOrderIds?: string[];
  } = {},
): Promise<BulkOperationSummary> {
  if (type === 'COURIER_ALL') {
    const { requireCourierPermission } = await import('@/features/courier/server');
    requireCourierPermission(user);
  }
  const scope = await resolveStatusWideScope(user);
  const select = { id: true, code: true } as const;

  let candidates: Array<{ id: string; code: string }> = [];
  let inconsistent: Array<{ id: string; code: string }> = [];

  // DISPATCH_ALL is Packaged only: the sweep must never dispatch a
  // Ready-to-dispatch order, because doing so bypasses the Ready Parcel
  // packaging step. Ready orders dispatch one by one via the normal status
  // workflow (with its rack-out acknowledgement) — selection or not.
  const sourceStatuses: OrderStatus[] =
    type === 'CONFIRM_ALL' ? ['PENDING'] : type === 'DISPATCH_ALL' ? ['PACKAGED'] : ['CONFIRMED'];
  const baseExtra: Prisma.OrderWhereInput | undefined =
    type === 'COURIER_ALL' ? { consignment: { is: null } } : undefined;

  const resolveEligible = async (): Promise<Array<{ id: string; code: string }>> =>
    prisma.order.findMany({
      where: statusWideWhereForScope(scope.storeIds, sourceStatuses, baseExtra),
      select,
      orderBy: ORDER_SEQUENCE_ORDER_BY,
    });

  const resolveExplicit = async (): Promise<Array<{ id: string; code: string }>> => {
    const requestedIds = [...new Set(options.orderIds ?? [])];
    if (requestedIds.length === 0) {
      throw new ValidationError(
        type === 'COURIER_ALL' ? 'Select at least one order for selected courier booking.' : 'Select at least one order to continue.',
        { orderIds: ['Required'] },
      );
    }
    const conditions: Prisma.OrderWhereInput[] = [{ id: { in: requestedIds } }];
    if (baseExtra) conditions.push(baseExtra);
    const found = await prisma.order.findMany({
      where: statusWideWhereForScope(scope.storeIds, sourceStatuses, { AND: conditions }),
      select,
      orderBy: ORDER_SEQUENCE_ORDER_BY,
    });
    const eligibleIds = new Set(found.map((candidate) => candidate.id));
    const outsideScope = requestedIds.filter((orderId) => !eligibleIds.has(orderId));
    if (outsideScope.length > 0) {
      throw new DomainError(
        type === 'COURIER_ALL'
          ? `No parcels were booked: ${outsideScope.length} of ${requestedIds.length} requested orders are not Confirmed orders without a parcel in your selected store scope. Refresh the list and try again.`
          : `No orders were changed: ${outsideScope.length} of ${requestedIds.length} requested orders are not ${type === 'CONFIRM_ALL' ? 'Pending orders' : 'Packaged orders'} in your selected store scope. Refresh the list and try again.`,
        type === 'COURIER_ALL' ? 'BULK_COURIER_SCOPE' : 'BULK_SELECTION_SCOPE',
      );
    }
    return found;
  };

  if (options.orderIds && options.deselectedOrderIds) {
    throw new ValidationError('Provide either an explicit selection or a deselected set, not both.', {
      orderIds: ['Conflicting selection'],
      deselectedOrderIds: ['Conflicting selection'],
    });
  }
  if (options.orderIds) {
    candidates = await resolveExplicit();
  } else if (options.deselectedOrderIds) {
    // Exclusions can only shrink the server-resolved eligible set, never widen
    // it — unknown deselected ids are simply inert.
    const excluded = new Set(options.deselectedOrderIds);
    candidates = (await resolveEligible()).filter((candidate) => !excluded.has(candidate.id));
  } else {
    candidates = await resolveEligible();
    if (type === 'COURIER_ALL') {
      inconsistent = await prisma.order.findMany({
        where: statusWideWhereForScope(scope.storeIds, ['CONFIRMED'], { consignment: { isNot: null } }),
        select,
        orderBy: ORDER_SEQUENCE_ORDER_BY,
      });
    }
  }

  const created = await withTransaction(async (tx) => {
    const operation = await tx.bulkOperation.create({
      data: {
        type,
        storeId: scope.storeId,
        storeIds: scope.storeIds as unknown as PrismaNS.InputJsonValue,
        provider: options.provider ?? null,
        consignmentIds: options.consignmentIds ? (options.consignmentIds as unknown as PrismaNS.InputJsonValue) : undefined,
        initiatedById: user.id,
        initiatedByName: user.name,
        candidateCount: candidates.length + inconsistent.length,
        unknownCount: inconsistent.length,
      },
    });
    /*
     * The canonical sequence is FROZEN into the durable operation: eligible
     * candidates are numbered first (canonical order), then the inconsistent
     * ones. Processing claims, progress pages, resumed runs and the final
     * result all read this persisted sequence — never candidate ids or row
     * timestamps.
     */
    const rows = [
      ...candidates.map((candidate, index) => ({
        operationId: operation.id,
        orderId: candidate.id,
        orderCode: candidate.code,
        sequence: index + 1,
      })),
      ...inconsistent.map((candidate, index) => ({
        operationId: operation.id,
        orderId: candidate.id,
        orderCode: candidate.code,
        sequence: candidates.length + index + 1,
        state: 'UNKNOWN' as BulkOperationCandidateState,
        reason: 'This Confirmed order already has a courier consignment but never moved to Ready to Dispatch. It was not booked again; reconcile its existing booking before retrying.',
        processedAt: new Date(),
      })),
    ];
    for (let index = 0; index < rows.length; index += 1000) {
      await tx.bulkOperationCandidate.createMany({ data: rows.slice(index, index + 1000) });
    }
    return operation;
  });
  return operationSummary(created);
}

export type StatusWideCandidate = { orderId: string; code: string; status: OrderStatus };

/**
 * The server-authorized candidate list behind the bulk preview dialogs:
 * exactly the orders a status-wide operation would process for this caller
 * right now (selected store scope, source status, courier bookability),
 * fetched as id/code/status only — previews never read full orders. The
 * dialog's selection is revalidated against this same scope at operation
 * creation, so a stale or tampered list cannot widen it.
 */
export async function statusWideCandidates(user: SessionUser, type: BulkOperationType): Promise<StatusWideCandidate[]> {
  if (type === 'COURIER_ALL') {
    const { requireCourierPermission } = await import('@/features/courier/server');
    requireCourierPermission(user);
  }
  const scope = await resolveStatusWideScope(user);
  const statuses: OrderStatus[] = type === 'CONFIRM_ALL' ? ['PENDING'] : type === 'DISPATCH_ALL' ? ['PACKAGED'] : ['CONFIRMED'];
  const rows = await prisma.order.findMany({
    where: statusWideWhereForScope(scope.storeIds, statuses, type === 'COURIER_ALL' ? { consignment: { is: null } } : undefined),
    select: { id: true, code: true, status: true },
    orderBy: ORDER_SEQUENCE_ORDER_BY,
  });
  return rows.map((row) => ({ orderId: row.id, code: row.code, status: row.status }));
}

/** Progress + one page of per-candidate results for a durable operation. */
export async function getStatusWideOperation(
  user: SessionUser,
  operationId: string,
  page = 1,
  pageSize = 100,
): Promise<{
  operation: BulkOperationSummary;
  candidates: Array<{ orderId: string; code: string; state: BulkOperationCandidateState; reason: string | null }>;
  total: number;
  page: number;
  pageCount: number;
}> {
  const operation = await assertOperationAccess(user, operationId);
  const safePage = Math.max(1, Math.floor(page) || 1);
  const safeSize = Math.min(500, Math.max(1, Math.floor(pageSize) || 100));
  const [rows, total] = await Promise.all([
    prisma.bulkOperationCandidate.findMany({
      where: { operationId },
      select: { orderId: true, orderCode: true, state: true, reason: true },
      // Result pages follow the operation's persisted canonical sequence.
      orderBy: [{ sequence: 'asc' }],
      skip: (safePage - 1) * safeSize,
      take: safeSize,
    }),
    prisma.bulkOperationCandidate.count({ where: { operationId } }),
  ]);
  return {
    operation: operationSummary(operation),
    candidates: rows.map((row) => ({ orderId: row.orderId, code: row.orderCode, state: row.state, reason: row.reason })),
    total,
    page: safePage,
    pageCount: Math.max(1, Math.ceil(total / safeSize)),
  };
}

async function recountOperation(operationId: string): Promise<BulkOperationSummary> {
  const grouped = await prisma.bulkOperationCandidate.groupBy({
    by: ['state'],
    where: { operationId },
    _count: { _all: true },
  });
  const counts = new Map(grouped.map((row) => [row.state, row._count._all]));
  const successCount = counts.get('SUCCEEDED') ?? 0;
  const failureCount = counts.get('FAILED') ?? 0;
  const skippedCount = counts.get('SKIPPED') ?? 0;
  const unknownCount = counts.get('UNKNOWN') ?? 0;
  const remaining = (counts.get('PENDING') ?? 0) + (counts.get('PROCESSING') ?? 0);
  const total = successCount + failureCount + skippedCount + unknownCount + remaining;
  const completed = remaining === 0;
  const updated = await prisma.bulkOperation.update({
    where: { id: operationId },
    data: {
      candidateCount: total,
      successCount,
      failureCount,
      skippedCount,
      unknownCount,
      status: completed ? 'COMPLETED' : 'PROCESSING',
      completedAt: completed ? new Date() : null,
    },
  });
  return operationSummary(updated);
}

/**
 * Claims the next bounded chunk of PENDING candidates. The claim is the
 * concurrency guard: two workers racing the same operation each flip rows
 * PENDING → PROCESSING with a state predicate, so a row can only ever be
 * claimed once. PROCESSING rows whose lease expired (a request died
 * mid-chunk) become claimable again.
 */
async function claimCandidates(operationId: string, limit: number) {
  const staleBefore = new Date(Date.now() - CLAIM_LEASE_MS);
  await prisma.bulkOperationCandidate.updateMany({
    where: { operationId, state: 'PROCESSING', claimedAt: { lt: staleBefore } },
    data: { state: 'PENDING', claimedAt: null },
  });
  /*
   * Claim order is the operation's persisted canonical sequence, so every
   * chunk — and a resumed run after a refresh or crash — continues exactly
   * where the sequence left off. The claim predicate (state PENDING) keeps
   * single-winner semantics; the sequence only decides WHICH pending rows
   * come next, never whether one is claimable.
   */
  const rows = await prisma.bulkOperationCandidate.findMany({
    where: { operationId, state: 'PENDING' },
    select: { id: true, orderId: true, orderCode: true },
    orderBy: [{ sequence: 'asc' }],
    take: limit,
  });
  const claimed: Array<{ id: string; orderId: string; orderCode: string }> = [];
  for (const row of rows) {
    const flipped = await prisma.bulkOperationCandidate.updateMany({
      where: { id: row.id, state: 'PENDING' },
      data: { state: 'PROCESSING', claimedAt: new Date(), attempts: { increment: 1 } },
    });
    if (flipped.count === 1) claimed.push(row);
  }
  return claimed;
}

async function settleCandidate(
  candidateId: string,
  state: Exclude<BulkOperationCandidateState, 'PENDING' | 'PROCESSING'>,
  reason?: string | null,
): Promise<void> {
  await prisma.bulkOperationCandidate.update({
    where: { id: candidateId },
    data: { state, reason: reason ?? null, processedAt: new Date() },
  });
}

const TRANSITION_OPERATION_SOURCE: Record<'CONFIRM_ALL' | 'DISPATCH_ALL', OrderStatus[]> = {
  CONFIRM_ALL: ['PENDING'],
  // Packaged only — see the DISPATCH_ALL candidate query in createBulkOperation.
  DISPATCH_ALL: ['PACKAGED'],
};
const TRANSITION_OPERATION_TARGET: Record<'CONFIRM_ALL' | 'DISPATCH_ALL', OrderStatus> = {
  CONFIRM_ALL: 'CONFIRMED',
  DISPATCH_ALL: 'DISPATCHED',
};

/**
 * Processes one bounded chunk of a durable operation and persists every
 * outcome before returning. Safe to call repeatedly (resume after refresh
 * or interruption) and concurrently (claims are single-winner). Every
 * candidate is revalidated against the operation's frozen store scope and
 * current domain eligibility before it is touched.
 */
export async function processStatusWideOperationChunk(
  user: SessionUser,
  operationId: string,
  limit = STATUS_WIDE_CHUNK,
): Promise<BulkOperationSummary> {
  const operation = await assertOperationAccess(user, operationId);
  if (operation.status === 'COMPLETED') return operationSummary(operation);
  if (operation.type === 'COURIER_ALL') {
    // Fail fast before claiming anything: the booking service re-checks this
    // per order store, but a caller without any courier permission must not
    // strand candidates in PROCESSING.
    const { requireCourierPermission } = await import('@/features/courier/server');
    requireCourierPermission(user);
  }
  const safeLimit = Math.min(500, Math.max(1, Math.floor(limit) || STATUS_WIDE_CHUNK));
  const claimed = await claimCandidates(operationId, safeLimit);
  if (claimed.length === 0) return recountOperation(operationId);
  if (operation.status === 'PENDING') {
    await prisma.bulkOperation.update({ where: { id: operationId }, data: { status: 'PROCESSING' } });
  }

  const scopeIds = (Array.isArray(operation.storeIds) ? (operation.storeIds as string[]) : []).filter(
    (id): id is string => typeof id === 'string',
  );

  if (operation.type === 'CONFIRM_ALL' || operation.type === 'DISPATCH_ALL') {
    const sourceStatuses = TRANSITION_OPERATION_SOURCE[operation.type];
    const target = TRANSITION_OPERATION_TARGET[operation.type];
    const orders = await prisma.order.findMany({
      where: { id: { in: claimed.map((row) => row.orderId) } },
      select: { id: true, code: true, status: true, storeId: true },
    });
    const byId = new Map(orders.map((order) => [order.id, order]));
    const candidateStoreIds = [...new Set(orders.map((order) => order.storeId))];
    const stores = await prisma.store.findMany({
      where: { id: { in: candidateStoreIds } },
      select: { id: true, isActive: true, deletedAt: true },
    });
    const storeById = new Map(stores.map((store) => [store.id, store]));

    for (const candidate of claimed) {
      const order = byId.get(candidate.orderId);
      if (!order) {
        await settleCandidate(candidate.id, 'SKIPPED', 'The order no longer exists.');
        continue;
      }
      const store = storeById.get(order.storeId);
      if (!scopeIds.includes(order.storeId) || !store || !store.isActive || store.deletedAt) {
        await settleCandidate(candidate.id, 'SKIPPED', 'The order\u2019s store is outside the operation\u2019s selected scope or is no longer active.');
        continue;
      }
      if (!sourceStatuses.includes(order.status)) {
        await settleCandidate(candidate.id, 'SKIPPED', `No longer ${sourceStatuses.join('/')} (${order.status}).`);
        continue;
      }
      try {
        /*
         * Every candidate goes through the standard status workflow, which
         * revalidates consignment, packaging batch linkage and inventory.
         * DISPATCH_ALL only ever carries Packaged orders now, so no rack-out
         * acknowledgement is involved: dispatching a Packaged order never
         * creates duplicate rack-out work (dispatch-order.ts suppresses the
         * pending update for batch-confirmed movements).
         */
        await changeOrderStatus(user, {
          orderId: candidate.orderId,
          status: target,
        });
        await settleCandidate(candidate.id, 'SUCCEEDED');
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'The transition failed.';
        const current = await prisma.order.findUnique({
          where: { id: candidate.orderId },
          select: { status: true },
        });
        if (current && !sourceStatuses.includes(current.status)) {
          await settleCandidate(candidate.id, 'SKIPPED', `No longer ${sourceStatuses.join('/')} (${current.status}); ${reason}`);
        } else {
          await settleCandidate(candidate.id, 'FAILED', reason);
        }
      }
    }
    return recountOperation(operationId);
  }

  // COURIER_ALL: eligible candidates go through the provider BULK endpoint;
  // each parcel result is settled independently (see bookConsignmentsBulk).
  const { bookConsignmentsBulk } = await import('@/features/courier/server');
  const orders = await prisma.order.findMany({
    where: { id: { in: claimed.map((row) => row.orderId) } },
    select: {
      id: true,
      code: true,
      status: true,
      storeId: true,
      consignment: { select: { id: true } },
    },
  });
  const byId = new Map(orders.map((order) => [order.id, order]));
  const candidateStoreIds = [...new Set(orders.map((order) => order.storeId))];
  const stores = await prisma.store.findMany({
    where: { id: { in: candidateStoreIds } },
    select: { id: true, isActive: true, deletedAt: true },
  });
  const storeById = new Map(stores.map((store) => [store.id, store]));

  const eligible: Array<{ candidateId: string; orderId: string }> = [];
  for (const candidate of claimed) {
    const order = byId.get(candidate.orderId);
    if (!order) {
      await settleCandidate(candidate.id, 'SKIPPED', 'The order no longer exists.');
      continue;
    }
    const store = storeById.get(order.storeId);
    if (!scopeIds.includes(order.storeId) || !store || !store.isActive || store.deletedAt) {
      await settleCandidate(candidate.id, 'SKIPPED', 'The order\u2019s store is outside the operation\u2019s selected scope or is no longer active.');
      continue;
    }
    if (order.consignment) {
      // Booked (or at least consignment-bearing) since the snapshot: never
      // submit again. A still-Confirmed order with a consignment is the
      // inconsistent state that needs reconciliation, not a silent skip.
      if (order.status === 'READY_TO_DISPATCH') {
        await settleCandidate(candidate.id, 'SKIPPED', 'Already booked with a courier.');
      } else {
        await settleCandidate(candidate.id, 'UNKNOWN', 'This order already has a courier consignment but is not Ready to Dispatch. It was not booked again; reconcile its existing booking.');
      }
      continue;
    }
    if (order.status !== 'CONFIRMED') {
      await settleCandidate(candidate.id, 'SKIPPED', `No longer Confirmed (${order.status}).`);
      continue;
    }
    eligible.push({ candidateId: candidate.id, orderId: candidate.orderId });
  }

  if (eligible.length > 0) {
    const outcome = await bookConsignmentsBulk(
      user,
      eligible.map((entry) => entry.orderId),
      operation.provider ?? undefined,
      (operation.consignmentIds as Record<string, string | null | undefined> | null) ?? undefined,
      { requireBulk: true, continueOnIneligible: true },
    );
    const updatedIds = new Set(outcome.updated.map((entry) => entry.orderId));
    const failedById = new Map(outcome.failed.map((entry) => [entry.orderId, entry]));
    const unknownById = new Map((outcome.unknown ?? []).map((entry) => [entry.orderId, entry]));
    for (const entry of eligible) {
      if (updatedIds.has(entry.orderId)) {
        await settleCandidate(entry.candidateId, 'SUCCEEDED');
      } else if (unknownById.has(entry.orderId)) {
        await settleCandidate(entry.candidateId, 'UNKNOWN', unknownById.get(entry.orderId)?.reason);
      } else if (failedById.has(entry.orderId)) {
        await settleCandidate(entry.candidateId, 'FAILED', failedById.get(entry.orderId)?.reason);
      } else {
        await settleCandidate(entry.candidateId, 'UNKNOWN', 'No booking outcome was recorded for this order; reconcile before retrying.');
      }
    }
  }
  return recountOperation(operationId);
}

/**
 * Re-queues only definitively FAILED candidates for another chunk-driven
 * pass. UNKNOWN candidates are never reset here: their external outcome
 * must be reconciled first (see the courier booking attempts).
 */
export async function retryFailedStatusWideOperation(user: SessionUser, operationId: string): Promise<BulkOperationSummary> {
  const operation = await assertOperationAccess(user, operationId);
  await prisma.bulkOperationCandidate.updateMany({
    where: { operationId, state: 'FAILED' },
    data: { state: 'PENDING', reason: null, processedAt: null, claimedAt: null },
  });
  await prisma.bulkOperation.update({
    where: { id: operationId },
    data: { status: operation.candidateCount > 0 ? 'PROCESSING' : operation.status, completedAt: null },
  });
  return recountOperation(operationId);
}

/**
 * Drives a durable operation to completion inside this request and returns
 * the legacy aggregate shape. The operation record remains the source of
 * truth; the returned arrays are assembled from the settled candidates.
 */
async function runOperationToCompletion(user: SessionUser, operationId: string): Promise<StatusWideResult> {
  for (;;) {
    const summary = await processStatusWideOperationChunk(user, operationId, STATUS_WIDE_CHUNK);
    if (summary.remainingCount === 0) break;
  }
  const result: StatusWideResult = { updated: [], failed: [], skipped: [], unknown: [] };
  for (let skip = 0; ; skip += 1000) {
    const rows = await prisma.bulkOperationCandidate.findMany({
      where: { operationId },
      select: { orderId: true, orderCode: true, state: true, reason: true },
      // The returned arrays are the canonical sequence, same as the claims.
      orderBy: [{ sequence: 'asc' }],
      skip,
      take: 1000,
    });
    if (rows.length === 0) break;
    for (const row of rows) {
      const entry = { orderId: row.orderId, code: row.orderCode };
      if (row.state === 'SUCCEEDED') result.updated.push(entry);
      else if (row.state === 'FAILED') result.failed.push({ ...entry, reason: row.reason ?? 'Failed.' });
      else if (row.state === 'SKIPPED') result.skipped.push({ ...entry, reason: row.reason ?? 'Skipped.' });
      else if (row.state === 'UNKNOWN') result.unknown.push({ ...entry, reason: row.reason ?? 'Outcome unknown; reconcile before retrying.' });
    }
    if (rows.length < 1000) break;
  }
  return result;
}

/** "Mark all as confirmed": every Pending order in the selected store scope through the normal stock-checked transition. */
export async function bulkMarkAllConfirmed(user: SessionUser): Promise<StatusWideResult> {
  const operation = await createStatusWideOperation(user, 'CONFIRM_ALL');
  return runOperationToCompletion(user, operation.id);
}

/**
 * "Mark all as dispatched": every Ready-to-dispatch AND Packaged order in
 * the selected store scope through the standard dispatch transition. The
 * dispatch service keeps the physical difference: Ready-to-dispatch orders
 * follow normal rack-out behaviour, Packaged orders (already racked out by
 * Ready Parcel) never rack out twice.
 */
export async function bulkMarkAllDispatched(user: SessionUser): Promise<StatusWideResult> {
  const operation = await createStatusWideOperation(user, 'DISPATCH_ALL');
  return runOperationToCompletion(user, operation.id);
}

/**
 * "Send all to courier" (ALL_CONFIRMED) or an explicit selected set
 * (SELECTED). The mode is explicit: the backend never infers status-wide
 * intent from a missing or empty id list, and SELECTED with no ids is a
 * validation error — it can never fall through to booking every Confirmed
 * order. Eligible candidates are booked through the provider BULK endpoint
 * in bounded chunks with independently settled per-parcel outcomes.
 */
export async function bulkBookAllConfirmed(
  user: SessionUser,
  input: {
    mode: 'SELECTED' | 'ALL_CONFIRMED';
    provider?: string;
    orderIds?: string[];
    consignmentIds?: Record<string, string | null | undefined>;
  },
): Promise<StatusWideResult> {
  if (input.mode === 'SELECTED') {
    const orderIds = [...new Set((input.orderIds ?? []).filter(Boolean))];
    if (orderIds.length === 0) {
      throw new ValidationError('Select at least one order for selected courier booking.', { orderIds: ['Required'] });
    }
    const operation = await createStatusWideOperation(user, 'COURIER_ALL', {
      provider: input.provider,
      consignmentIds: input.consignmentIds,
      orderIds,
    });
    return runOperationToCompletion(user, operation.id);
  }
  const operation = await createStatusWideOperation(user, 'COURIER_ALL', {
    provider: input.provider,
    consignmentIds: input.consignmentIds,
  });
  return runOperationToCompletion(user, operation.id);
}


/** Statuses present in a selection, for the dialog's dropdown. */
export async function selectionStatuses(orderIds: string[]): Promise<OrderStatus[]> {
  const rows = await prisma.order.findMany({ where: { id: { in: orderIds } }, select: { status: true } });
  return [...new Set(rows.map((row) => row.status))];
}
