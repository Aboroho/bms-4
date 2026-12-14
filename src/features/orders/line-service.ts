import 'server-only';

import type { OrderLineStatus, Prisma } from '@prisma/client';
import type { Tx } from '@/lib/db';
import { ConflictError, DomainError, ValidationError, VersionConflictError } from '@/lib/errors';
import { dec, money } from '@/lib/money';
import { applyMovements } from '@/features/inventory/service';
import type { MovementInput } from '@/features/inventory/types';
import { deriveOrderStatus, DISPATCHED_ORDER_STATUSES, IN_FLIGHT_LINE_STATUSES, RESERVING_LINE_STATUSES } from '@/features/orders/status-rules';

/**
 * Line-item status orchestration (policy §7, §9).
 *
 * Every quantity change on an order goes through `transitionLineStatuses`:
 *
 *   - validate the requested transition against the matrix;
 *   - split partial quantities into their own line row (pricing and history are
 *     preserved by `splitLineTx`);
 *   - write the inventory movement for the status pair;
 *   - record the line history and re-derive the order status.
 *
 * Nothing here writes the order header directly; the caller re-derives it with
 * `rederiveOrderStatus`.
 */

export type LineTransitionRequest = {
  lineId: string;
  quantity: number;
  targetStatus: OrderLineStatus;
  /** Store used by every store-scoped movement of this transition. */
  transitStoreId?: string | null;
  reason?: string | null;
};

type TransitionContext = {
  userId: string | null;
  userName: string;
  isSystem?: boolean;
};

export type LineTransitionEffect = {
  lineId: string;
  sourceLineId: string;
  quantity: number;
  fromStatus: OrderLineStatus;
  targetStatus: OrderLineStatus;
  movement: MovementInput;
};

/**
 * The bucket pair for a line status transition, or null when the transition
 * moves no stock (a pre-dispatch status change between unbooked states).
 */
export function movementForLineTransition(input: {
  stockItemId: string;
  from: OrderLineStatus;
  to: OrderLineStatus;
  quantity: number;
  transitStoreId: string;
  orderStoreId: string;
  reference: { type: string; id: string; number?: string | null; lineId?: string | null; reason?: string | null };
}): MovementInput | null {
  const { from, to, quantity, stockItemId } = input;
  const base = {
    stockItemId,
    quantity,
    referenceType: input.reference.type,
    referenceId: input.reference.id,
    referenceNumber: input.reference.number ?? null,
    referenceLineId: input.reference.lineId ?? null,
    reason: input.reference.reason ?? null,
  };
  const orderStore = input.orderStoreId;
  const transitStore = input.transitStoreId;

  const reserving = new Set<OrderLineStatus>(RESERVING_LINE_STATUSES);
  const reservingFrom = reserving.has(from);
  const reservingTo = reserving.has(to);
  /*
   * Outcomes that settle a reservation rather than release it. A dispatched
   * order keeps its lines in a reserving status (Confirmed), so the same
   * "Booked" quantity can either be delivered or recalled; both must be decided
   * before the generic "left the reservation → put the units back on the shelf"
   * rule, which would otherwise silently restock a parcel that is still out.
   */
  const settlesFromReservation = reservingFrom && (to === 'DELIVERED' || to === 'RETURN_PROCESSING');

  if (reservingFrom && reservingTo) return null;
  if (!settlesFromReservation) {
    // Reserve / release inside the store.
    if (reservingTo && !reservingFrom) return { ...base, sourceBucket: 'ON_HAND', destinationBucket: 'BOOKED', sourceStoreId: orderStore, destinationStoreId: orderStore, type: 'ORDER_STATUS' };
    if (reservingFrom) {
      return { ...base, sourceBucket: 'BOOKED', destinationBucket: 'ON_HAND', sourceStoreId: orderStore, destinationStoreId: orderStore, type: 'ORDER_STATUS' };
    }
  }
  // Reserving → delivered without a dispatch stamp: the units were still booked
  // in the store (booked and dispatched in one step), so the delivery takes them
  // straight from Booked to Complete.
  if (reservingFrom && to === 'DELIVERED') {
    return { ...base, sourceBucket: 'BOOKED', destinationBucket: 'COMPLETE', sourceStoreId: orderStore, destinationStoreId: orderStore, type: 'ORDER_STATUS' };
  }

  switch (to) {
    case 'DISPATCHED':
      return { ...base, sourceBucket: 'BOOKED', destinationBucket: 'OUTGOING_TRANSIT', sourceStoreId: orderStore, destinationStoreId: orderStore, type: 'ORDER_STATUS' };
    case 'DELIVERED':
      if (from === 'RETURN_PROCESSING' || from === 'EXCHANGE_PROCESSING') {
        // Correction: move the units back to Complete without a physical receipt.
        return { ...base, sourceBucket: 'INCOMING_TRANSIT', destinationBucket: 'COMPLETE', sourceStoreId: transitStore, destinationStoreId: orderStore, type: 'ORDER_STATUS' };
      }
      if (['RETURNED', 'DAMAGED', 'LOST', 'EXCHANGED'].includes(from)) {
        return { ...base, sourceBucket: from === 'DAMAGED' ? 'DAMAGED' : from === 'LOST' ? 'LOST' : 'ON_HAND', destinationBucket: 'COMPLETE', sourceStoreId: transitStore, destinationStoreId: orderStore, type: 'ORDER_STATUS' };
      }
      return { ...base, sourceBucket: 'OUTGOING_TRANSIT', destinationBucket: 'COMPLETE', sourceStoreId: orderStore, destinationStoreId: orderStore, type: 'ORDER_STATUS' };
    case 'RETURN_PROCESSING':
      // Recall the parcel: a line whose delivery was never recorded was still
      // booked in the store, so its units come back from Booked; a delivered
      // unit returns from Complete.
      if (reservingFrom) {
        return { ...base, sourceBucket: 'BOOKED', destinationBucket: 'INCOMING_TRANSIT', sourceStoreId: orderStore, destinationStoreId: transitStore, type: 'ORDER_STATUS' };
      }
      return { ...base, sourceBucket: 'COMPLETE', destinationBucket: 'INCOMING_TRANSIT', sourceStoreId: orderStore, destinationStoreId: transitStore, type: 'ORDER_STATUS' };
    case 'RETURNED':
      return { ...base, sourceBucket: 'INCOMING_TRANSIT', destinationBucket: 'ON_HAND', sourceStoreId: transitStore, destinationStoreId: transitStore, type: 'ORDER_STATUS' };
    case 'DAMAGED':
      return { ...base, sourceBucket: 'INCOMING_TRANSIT', destinationBucket: 'DAMAGED', sourceStoreId: transitStore, destinationStoreId: transitStore, type: 'ORDER_STATUS' };
    case 'LOST':
      return { ...base, sourceBucket: from === 'RETURN_PROCESSING' ? 'INCOMING_TRANSIT' : 'ON_HAND', destinationBucket: 'LOST', sourceStoreId: transitStore, destinationStoreId: transitStore, type: 'ORDER_STATUS' };
    case 'EXCHANGE_PROCESSING':
      return { ...base, sourceBucket: 'COMPLETE', destinationBucket: 'INCOMING_TRANSIT', sourceStoreId: orderStore, destinationStoreId: transitStore, type: 'EXCHANGE' };
    case 'EXCHANGED':
      return { ...base, sourceBucket: 'INCOMING_TRANSIT', destinationBucket: 'ON_HAND', sourceStoreId: transitStore, destinationStoreId: transitStore, type: 'EXCHANGE' };
    default:
      return null;
  }
}

/**
 * Splits a line so that `quantity` moves to `status` while the remainder stays
 * where it is. Returns the id of the line that now holds the moved quantity.
 * Proportional pricing and ledger history are preserved (policy §7.3).
 */
export async function splitLineTx(
  tx: Tx,
  input: { lineId: string; quantity: number; status: OrderLineStatus; label?: string },
): Promise<{ newLineId: string; keptLineId: string } | null> {
  const line = await tx.orderLine.findUniqueOrThrow({
    where: { id: input.lineId },
    select: {
      id: true,
      orderId: true,
      position: true,
      quantity: true,
      returnedQuantity: true,
      exchangedQuantity: true,
      unitPrice: true,
      listPrice: true,
      lineTotal: true,
      lineDiscount: true,
      discountType: true,
      discountValue: true,
      productCostSnapshot: true,
      costSnapshotAt: true,
      stockItemId: true,
      productTitle: true,
      variantLabel: true,
      sku: true,
      imageUrl: true,
      productType: true,
      attributesSnapshot: true,
      isPriceOverridden: true,
      transitStoreId: true,
      order: { select: { code: true } },
    },
  });
  const moved = input.quantity;
  if (moved <= 0 || moved >= line.quantity) return null;
  const kept = line.quantity - moved;

  // Proportional division: the moved units take their exact share of the line
  // money and the kept units keep the rest, so the two always add back up.
  const movedLineTotal = money(dec(line.lineTotal).times(moved).div(line.quantity));
  const keptLineTotal = money(dec(line.lineTotal).minus(movedLineTotal));
  const movedDiscount = money(dec(line.lineDiscount).times(moved).div(line.quantity));
  const keptDiscount = money(dec(line.lineDiscount).minus(movedDiscount));
  const movedDiscountValue = line.discountValue
    ? line.discountType === 'PERCENT'
      ? line.discountValue
      : money(dec(line.discountValue).times(moved).div(line.quantity))
    : null;
  const keptDiscountValue = line.discountValue
    ? line.discountType === 'PERCENT'
      ? line.discountValue
      : money(dec(line.discountValue).minus(movedDiscountValue ?? 0))
    : null;
  const movedCounter = (value: number) => Math.min(moved, Math.max(0, Math.round((value * moved) / line.quantity)));
  const movedReturned = movedCounter(line.returnedQuantity);
  const movedExchanged = movedCounter(line.exchangedQuantity);

  await tx.orderLine.update({
    where: { id: line.id },
    data: {
      quantity: kept,
      returnedQuantity: line.returnedQuantity - movedReturned,
      exchangedQuantity: line.exchangedQuantity - movedExchanged,
      lineTotal: keptLineTotal,
      lineDiscount: keptDiscount,
      discountValue: keptDiscountValue,
    },
  });

  // Carry the line's own history across so the split row tells the same story.
  const inherited = await tx.orderStatusHistory.findMany({
    where: { orderId: line.orderId, orderLineId: line.id, scope: 'LINE' },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { fromStatus: true, toStatus: true, reason: true, note: true, actorId: true, actorName: true, isSystem: true, createdAt: true },
  });

  const created = await tx.orderLine.create({
    data: {
      orderId: line.orderId,
      stockItemId: line.stockItemId,
      position: (await tx.orderLine.count({ where: { orderId: line.orderId } })) + 1,
      productTitle: line.productTitle,
      variantLabel: line.variantLabel,
      sku: line.sku,
      imageUrl: line.imageUrl,
      productType: line.productType,
      listPrice: line.listPrice,
      attributesSnapshot: line.attributesSnapshot as Prisma.InputJsonValue,
      quantity: moved,
      unitPrice: line.unitPrice,
      isPriceOverridden: line.isPriceOverridden,
      discountType: line.discountType,
      discountValue: movedDiscountValue,
      lineDiscount: movedDiscount,
      lineTotal: movedLineTotal,
      status: input.status,
      returnedQuantity: movedReturned,
      exchangedQuantity: movedExchanged,
      transitStoreId: line.transitStoreId,
      productCostSnapshot: line.productCostSnapshot,
      costSnapshotAt: line.costSnapshotAt,
      sourceOrderLineId: line.id,
      splitFromPosition: line.position + 1,
      metadata: { splitFrom: input.label ?? `Split from line ${line.position + 1}` },
    },
    select: { id: true },
  });

  if (inherited.length > 0) {
    await tx.orderStatusHistory.createMany({
      data: inherited.map((event) => ({
        orderId: line.orderId,
        orderLineId: created.id,
        scope: 'LINE',
        fromStatus: event.fromStatus,
        toStatus: event.toStatus,
        quantity: moved,
        reason: event.reason,
        note: event.note,
        actorId: event.actorId,
        actorName: event.actorName,
        isSystem: event.isSystem,
        createdAt: event.createdAt,
      })),
    });
  }
  await tx.orderDeliveryLog.create({
    data: {
      orderId: line.orderId,
      event: 'LINE_SPLIT',
      detail: `${line.order.code}: ${moved} unit(s) split from a line of ${moved + kept}, ${kept} kept`,
      isSystem: true,
    },
  });
  return { newLineId: created.id, keptLineId: line.id };
}

/**
 * Applies a set of line transitions atomically: validates each one, splits when
 * partial, posts the movement for the status pair, records history.
 *
 * The caller owns the surrounding transaction and re-derives the order status
 * after committing the line changes.
 */
export async function applyLineTransitions(
  tx: Tx,
  context: TransitionContext,
  input: {
    orderId: string;
    orderCode: string;
    orderStoreId: string;
    transitions: Array<{
      line: { id: string; stockItemId: string; status: OrderLineStatus; quantity: number; returnedQuantity: number; exchangedQuantity: number };
      request: LineTransitionRequest;
      /** Set when the movement must be tagged with an exchange reference. */
      exchangeStoreId?: string | null;
      reason?: string | null;
    }>;
    reason: string;
    referenceType?: string;
  },
): Promise<Array<{ lineId: string; from: OrderLineStatus; to: OrderLineStatus; quantity: number }>> {
  const results: Array<{ lineId: string; from: OrderLineStatus; to: OrderLineStatus; quantity: number }> = [];

  for (const entry of input.transitions) {
    const { line, request } = entry;
    if (!Number.isInteger(request.quantity) || request.quantity <= 0) {
      throw new ValidationError('Enter a quantity greater than zero.');
    }
    if (request.quantity > line.quantity) {
      throw new DomainError(`Only ${line.quantity} unit(s) are available on that line.`, 'QUANTITY_EXCEEDS_LINE');
    }
    const transitStoreId = request.transitStoreId ?? input.orderStoreId;

    const plan = movementForLineTransition({
      stockItemId: line.stockItemId,
      from: line.status,
      to: request.targetStatus,
      quantity: request.quantity,
      transitStoreId,
      orderStoreId: input.orderStoreId,
      reference: {
        type: entry.exchangeStoreId ? 'ExchangeLink' : (input.referenceType ?? 'Order'),
        id: input.orderId,
        number: input.orderCode,
        lineId: line.id,
        reason: request.reason ?? input.reason,
      },
    });

    let targetLineId = line.id;
    if (request.quantity < line.quantity) {
      const split = await splitLineTx(tx, { lineId: line.id, quantity: request.quantity, status: request.targetStatus });
      if (!split) throw new ConflictError('Could not split the requested quantity.');
      targetLineId = split.newLineId;
    } else {
      await tx.orderLine.update({
        where: { id: line.id },
        data: {
          status: request.targetStatus,
          ...(request.targetStatus === 'RETURN_PROCESSING' || request.targetStatus === 'EXCHANGE_PROCESSING' ? { transitStoreId } : {}),
        },
      });
    }

    if (request.targetStatus === 'RETURN_PROCESSING') {
      await tx.orderLine.update({ where: { id: targetLineId }, data: { returnedQuantity: line.returnedQuantity + request.quantity } });
    }
    if (request.targetStatus === 'EXCHANGE_PROCESSING') {
      await tx.orderLine.update({ where: { id: targetLineId }, data: { exchangedQuantity: line.exchangedQuantity + request.quantity } });
    }
    if (request.targetStatus === 'RETURNED' || request.targetStatus === 'DAMAGED' || request.targetStatus === 'LOST') {
      await tx.orderLine.update({
        where: { id: targetLineId },
        data: { returnedQuantity: Math.max(0, line.returnedQuantity - request.quantity) },
      });
    }

    if (plan) {
      await applyMovements(tx, [{ ...plan, referenceLineId: targetLineId }], {
        actorId: context.userId,
        actorName: context.userName,
        isSystem: context.isSystem ?? false,
        referenceLabel: input.orderCode,
      });
    }

    await tx.orderStatusHistory.create({
      data: {
        orderId: input.orderId,
        fromStatus: line.status,
        toStatus: request.targetStatus,
        scope: 'LINE',
        orderLineId: targetLineId,
        quantity: request.quantity,
        reason: request.reason ?? input.reason,
        actorId: context.userId,
        actorName: context.userName,
        isSystem: context.isSystem ?? false,
      },
    });
    results.push({ lineId: targetLineId, from: line.status, to: request.targetStatus, quantity: request.quantity });
  }
  return results;
}

/** Derives the header status from the current line quantities (policy §8.2). */
export async function rederiveOrderStatus(
  tx: Tx,
  orderId: string,
  options: { user?: { id: string; name: string } | null; reason: string },
): Promise<{ from: string; to: string } | null> {
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    select: { id: true, code: true, storeId: true, status: true, version: true, deliveredAt: true },
  });
  const lines = await tx.orderLine.findMany({ where: { orderId }, select: { status: true, quantity: true } });
  let derived = deriveOrderStatus(lines);
  if (derived === null) return null;
  /*
   * Dispatch is an order-level fact: the parcel left the store while its lines
   * still describe units in the parcel (Confirmed/Pending/Ready to dispatch).
   * Deriving from those quantities alone would report "Pending", so a dispatched
   * order keeps `DISPATCHED` while every unit is still out. As soon as one line
   * reports an outcome the header describes the real mix instead (MIXED, PD
   * processing, …) — that is the courier telling us what actually happened.
   */
  const inFlight = lines.some((line) => IN_FLIGHT_LINE_STATUSES.includes(line.status));
  const settled = lines.some((line) => !IN_FLIGHT_LINE_STATUSES.includes(line.status) && line.quantity > 0);
  if (DISPATCHED_ORDER_STATUSES.includes(order.status) && inFlight && !settled) {
    derived = 'DISPATCHED';
  }
  if (derived === order.status) return null;

  const changed = await tx.order.updateMany({
    where: { id: order.id, version: order.version },
    data: {
      status: derived,
      ...(derived === 'DELIVERED' && order.deliveredAt === null ? { deliveredAt: new Date() } : {}),
      version: { increment: 1 },
    },
  });
  if (changed.count !== 1) throw new VersionConflictError('order');

  await tx.orderStatusHistory.create({
    data: {
      orderId,
      fromStatus: order.status,
      toStatus: derived,
      scope: 'ORDER',
      reason: options.reason,
      actorId: options.user?.id ?? null,
      actorName: options.user?.name ?? 'System',
      isSystem: true,
    },
  });
  return { from: order.status, to: derived };
}

export async function recalculateOrderProfitLoss(tx: Tx, orderId: string): Promise<void> {
  const { computeOrderProfitSnapshot } = await import('@/features/orders/profit');
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: {
      channel: true,
      collectedAmount: true,
      amountPaid: true,
      courierDeductionDelivery: true,
      courierDeductionCod: true,
      refundedAmount: true,
      lines: { select: { quantity: true, status: true, productCostSnapshot: true } },
    },
  });
  if (!order) return;
  const snapshot = computeOrderProfitSnapshot(order);
  await tx.order.update({
    where: { id: orderId },
    data: {
      profitLossResolved: snapshot.resolved,
      profitLossAmount: snapshot.profitLossAmount,
      resolvedLineItemCost: snapshot.resolvedLineItemCost,
    },
  });
}
