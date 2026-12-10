import 'server-only';

import type { OrderInternalStatus, Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import type { SessionUser } from '@/lib/auth/session';
import { changeInternalStatus } from '@/features/orders/service';
import { allowedInternalTransitions, statusHoldsReservation, INTERNAL_STATUS_LABELS } from '@/features/orders/status';
import { canAccessStore } from '@/lib/auth/session';
import { NotFoundError } from '@/lib/errors';
import { payableAfterAdvance } from '@/features/orders/pricing';

/**
 * Bulk order operations (spec 7.2).
 *
 * Two rules shape this module:
 *   1. Every selected order is validated before anything is written, and the
 *      preview reports exactly which orders are blocked and why.
 *   2. A blocked order never prevents the others: eligible orders are updated
 *      and the failures are reported back individually.
 */

export type BulkBlockReason = { orderId: string; code: string; reason: string; from: OrderInternalStatus };

export type BulkPreview = {
  /** Statuses reachable from EVERY selected order, so the dropdown is safe. */
  reachable: OrderInternalStatus[];
  eligible: Array<{ orderId: string; code: string; from: OrderInternalStatus }>;
  blocked: BulkBlockReason[];
  /** Units that will be reserved (+), released (−) or deducted. */
  unitsToReserve: number;
  unitsToRelease: number;
  unitsToDeduct: number;
  courierCalls: number;
};

const STATUS_FLOW_LABEL = (status: OrderInternalStatus) => INTERNAL_STATUS_LABELS[status] ?? status;

/** Statuses every selected order can reach without an override. */
export function commonTargets(statuses: OrderInternalStatus[]): OrderInternalStatus[] {
  if (statuses.length === 0) return [];
  const [first, ...rest] = statuses;
  const candidates = allowedInternalTransitions(first!).filter((status) => status !== first);
  return candidates.filter((status) => rest.every((from) => allowedInternalTransitions(from).includes(status)));
}

/**
 * Why a single order cannot take the target status. Returns null when it can.
 *
 * Cancellation is refused once the parcel has been dispatched: the goods are
 * physically out, so the honest paths are return processing or a courier
 * cancellation, not an internal status flip. Confirmation re-checks stock.
 */
async function blockReasonFor(
  order: { id: string; code: string; internalStatus: OrderInternalStatus; storeId: string; isExchange: boolean },
  target: OrderInternalStatus,
  override: boolean,
  allowStockOverride: boolean,
): Promise<string | null> {
  const from = order.internalStatus;
  const allowed = allowedInternalTransitions(from).includes(target);
  if (!allowed && !override) {
    return `${order.code} is ${STATUS_FLOW_LABEL(from)}; ${STATUS_FLOW_LABEL(target).toLowerCase()} is not an allowed next step.`;
  }
  if (target === 'CANCELLED' && ['DISPATCHED', 'DELIVERED', 'PARTIALLY_DELIVERED', 'RETURNED', 'RETURN_PROCESSING'].includes(from)) {
    return `${order.code} is ${STATUS_FLOW_LABEL(from)}; cancellation is not allowed after dispatch.`;
  }
  if (target === 'CONFIRMED' || target === 'PRE_ORDER') {
    // Confirmation promises the stock; pre-order classification is a stock claim too.
    const lines = await prisma.orderLine.findMany({
      where: { orderId: order.id, status: { in: ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH'] } },
      select: { stockItemId: true, quantity: true },
    });
    const balances = await prisma.inventoryStockBalance.findMany({
      where: { storeId: order.storeId, stockItemId: { in: lines.map((line) => line.stockItemId) } },
      select: { stockItemId: true, onHand: true, reserved: true },
    });
    const availableByItem = new Map(
      balances.map((balance) => [balance.stockItemId, Number(balance.onHand) - Number(balance.reserved)]),
    );
    const currentOrder = from === target;
    const shortages = lines.filter((line) => {
      const available = availableByItem.get(line.stockItemId) ?? 0;
      // Stock already reserved for THIS order counts as usable on re-confirm.
      const held = statusHoldsReservation(from) ? line.quantity : 0;
      return !currentOrder && available + held < line.quantity;
    });
    if (shortages.length > 0 && !allowStockOverride) {
      return `${order.code} has insufficient stock for ${shortages.length} ${shortages.length === 1 ? 'variant' : 'variants'}.`;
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
export async function overridePreview(orderId: string, target: OrderInternalStatus): Promise<{
  code: string;
  from: OrderInternalStatus;
  to: OrderInternalStatus;
  stock: Array<{ sku: string; productTitle: string; quantity: number; effect: 'reserve' | 'release' | 'deduct' | 'none'; note: string }>;
  courier: string;
  settlement: string;
}> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      code: true,
      internalStatus: true,
      courierStatus: true,
      settlementStatus: true,
      consignment: { select: { id: true } },
      lines: { where: { status: { notIn: ['CANCELLED'] } }, orderBy: { position: 'asc' }, select: { sku: true, productTitle: true, quantity: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  const wasHolding = statusHoldsReservation(order.internalStatus);
  const willHold = statusHoldsReservation(target);

  const stock = order.lines.map((line) => {
    let effect: 'reserve' | 'release' | 'deduct' | 'none' = 'none';
    let note = 'Stock unchanged';
    if (target === 'DISPATCHED' && order.internalStatus !== 'DISPATCHED') {
      effect = 'deduct';
      note = `Deducts ${line.quantity} from on-hand and records a sale`;
    } else if (wasHolding && !willHold) {
      effect = 'release';
      note = `Releases ${line.quantity} back to available`;
    } else if (!wasHolding && willHold) {
      effect = 'reserve';
      note = `Reserves ${line.quantity}, reducing what others can sell`;
    }
    return { sku: line.sku, productTitle: line.productTitle, quantity: line.quantity, effect, note };
  });

  let courier = 'No courier action';
  if (target === 'CANCELLED' && order.consignment) courier = 'Existing consignment is cancelled and flagged for sync';
  else if (target === 'DISPATCHED' && !order.consignment) courier = 'No consignment booked — dispatch will show as unbooked';
  else if (order.consignment) courier = 'Existing consignment is left as it is';

  const settlement = ['RETURNED', 'EXCHANGED', 'CANCELLED'].includes(target)
    ? `Settlement moves to ${order.settlementStatus === 'SETTLED' ? 'a refund review' : 'not applicable'}`
    : 'Settlement unchanged';

  return { code: order.code, from: order.internalStatus, to: target, stock, courier, settlement };
}

export async function previewBulkStatus(
  user: SessionUser,
  input: { orderIds: string[]; target: OrderInternalStatus; override?: boolean },
): Promise<BulkPreview> {
  const orders = await prisma.order.findMany({
    where: { id: { in: input.orderIds } },
    select: {
      id: true,
      code: true,
      internalStatus: true,
      storeId: true,
      isExchange: true,
      courierStatus: true,
      lines: { select: { quantity: true, status: true } },
    },
  });
  const allowStockOverride = user.isAdministrator || user.permissions.has('orders.stock_override');
  const byId = new Map(orders.map((order) => [order.id, order]));

  const eligible: BulkPreview['eligible'] = [];
  const blocked: BulkBlockReason[] = [];

  for (const orderId of input.orderIds) {
    const order = byId.get(orderId);
    if (!order) {
      blocked.push({ orderId, code: orderId, reason: 'Order not found.', from: 'PENDING' });
      continue;
    }
    if (!canAccessStore(user, order.storeId)) {
      blocked.push({ orderId, code: order.code, reason: `You do not have access to ${order.code}'s store.`, from: order.internalStatus });
      continue;
    }
    const reason = await blockReasonFor(order, input.target, Boolean(input.override), allowStockOverride);
    if (reason) blocked.push({ orderId: order.id, code: order.code, reason, from: order.internalStatus });
    else eligible.push({ orderId: order.id, code: order.code, from: order.internalStatus });
  }

  // Consequences, computed only from orders that will actually change.
  let unitsToReserve = 0;
  let unitsToRelease = 0;
  let unitsToDeduct = 0;
  let courierCalls = 0;
  for (const entry of eligible) {
    const order = byId.get(entry.orderId)!;
    const units = order.lines.filter((line) => line.status !== 'CANCELLED').reduce((total, line) => total + line.quantity, 0);
    const wasHolding = statusHoldsReservation(entry.from);
    const willHold = statusHoldsReservation(input.target);
    if (!wasHolding && willHold) unitsToReserve += units;
    if (wasHolding && !willHold && input.target !== 'DISPATCHED') unitsToRelease += units;
    if (input.target === 'DISPATCHED' && wasHolding) unitsToDeduct += units;
    // Booking/cancelling consignments is an external call, surfaced as a warning.
    if (input.target === 'READY_TO_DISPATCH' || (input.target === 'CANCELLED' && order.courierStatus !== 'NOT_BOOKED')) courierCalls += 1;
  }

  const statuses = orders.map((order) => order.internalStatus);
  return {
    reachable: commonTargets(statuses),
    eligible,
    blocked,
    unitsToReserve,
    unitsToRelease,
    unitsToDeduct,
    courierCalls,
  };
}

export type BulkResult = {
  updated: Array<{ orderId: string; code: string }>;
  failed: Array<{ orderId: string; code: string; reason: string }>;
};

/**
 * Applies the target status to each eligible order independently (spec 7.2).
 *
 * Deliberately NOT one big transaction: a single blocked order must not roll
 * back the ones that succeeded. Each order uses the same service the detail
 * page uses, so stock, history and activity stay identical.
 */
export async function bulkChangeStatus(
  user: SessionUser,
  input: { orderIds: string[]; target: OrderInternalStatus; reason?: string | null; override?: boolean },
): Promise<BulkResult> {
  const preview = await previewBulkStatus(user, input);
  const updated: BulkResult['updated'] = [];
  const failed: BulkResult['failed'] = preview.blocked.map((entry) => ({ orderId: entry.orderId, code: entry.code, reason: entry.reason }));
  const allowStockOverride = user.isAdministrator || user.permissions.has('orders.stock_override');

  for (const entry of preview.eligible) {
    try {
      await changeInternalStatus(user, {
        orderId: entry.orderId,
        status: input.target,
        reason: input.reason ?? null,
        override: Boolean(input.override),
        allowStockOverride,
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
 * one place. Orders that cannot be booked are reported, never skipped silently.
 */
export async function bulkBookCourier(
  user: SessionUser,
  input: { orderIds: string[]; provider?: string },
): Promise<BulkResult> {
  const { bookConsignment } = await import('@/features/courier/service');
  const orders = await prisma.order.findMany({
    where: { id: { in: input.orderIds } },
    select: {
      id: true,
      code: true,
      storeId: true,
      internalStatus: true,
      courierStatus: true,
      customerName: true,
      customerPhone: true,
      deliveryAddress: true,
      deliveryDistrict: true,
      customerCollectable: true,
      amountPaid: true,
      consignment: { select: { id: true } },
    },
  });
  const byId = new Map(orders.map((order) => [order.id, order]));

  const updated: BulkResult['updated'] = [];
  const failed: BulkResult['failed'] = [];

  for (const orderId of input.orderIds) {
    const order = byId.get(orderId);
    if (!order) {
      failed.push({ orderId, code: orderId, reason: 'Order not found.' });
      continue;
    }
    if (!canAccessStore(user, order.storeId)) {
      failed.push({ orderId, code: order.code, reason: 'You do not have access to this order’s store.' });
      continue;
    }
    if (order.consignment) {
      failed.push({ orderId, code: order.code, reason: 'Already booked with a courier.' });
      continue;
    }
    if (!['CONFIRMED', 'READY_TO_DISPATCH'].includes(order.internalStatus)) {
      failed.push({
        orderId,
        code: order.code,
        reason: `Must be Confirmed or Ready to Dispatch before booking (currently ${STATUS_FLOW_LABEL(order.internalStatus)}).`,
      });
      continue;
    }
    try {
      await bookConsignment(user, {
        orderId: order.id,
        provider: input.provider,
        recipientName: order.customerName,
        recipientPhone: order.customerPhone ?? '',
        recipientAddress: `${order.deliveryAddress}${order.deliveryDistrict ? `, ${order.deliveryDistrict}` : ''}`,
        // An advance already paid is not collected again at the door.
        codAmount: payableAfterAdvance({ customerCollectable: order.customerCollectable, amountPaid: order.amountPaid }).toString(),
      });
      updated.push({ orderId: order.id, code: order.code });
    } catch (error) {
      failed.push({ orderId: order.id, code: order.code, reason: error instanceof Error ? error.message : 'Booking failed.' });
    }
  }

  return { updated, failed };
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
 * Same per-order rules as a selection: an unbookable order is reported, never
 * forced, and the rest still go.
 */
export async function bulkBookAllConfirmed(
  user: SessionUser,
  input: { storeId: string | null; provider?: string; filters?: { q?: string; from?: string; to?: string; district?: string }; limit?: number },
): Promise<BulkResult> {
  const conditions: Prisma.OrderWhereInput[] = [{ internalStatus: 'CONFIRMED' }, { consignment: { is: null } }];
  if (input.storeId) conditions.push({ storeId: input.storeId });
  if (!user.isAdministrator) conditions.push({ storeId: { in: user.storeIds.length ? user.storeIds : ['__none__'] } });
  if (input.filters?.q) {
    const q = input.filters.q;
    conditions.push({
      OR: [
        { code: { contains: q } },
        { customerName: { contains: q } },
        { customerPhone: { contains: q } },
      ],
    });
  }
  if (input.filters?.district) conditions.push({ deliveryDistrict: input.filters.district });
  // A ceiling keeps one click from becoming an unbounded job (and a stuck request).
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 200);
  const candidates = await prisma.order.findMany({
    where: { AND: conditions },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });
  if (candidates.length === 0) return { updated: [], failed: [] };
  return bulkBookCourier(user, { orderIds: candidates.map((row) => row.id), provider: input.provider });
}

/** Statuses present in a selection, for the dialog's dropdown. */
export async function selectionStatuses(orderIds: string[]): Promise<OrderInternalStatus[]> {
  const rows = await prisma.order.findMany({ where: { id: { in: orderIds } }, select: { internalStatus: true } });
  return [...new Set(rows.map((row) => row.internalStatus))];
}
