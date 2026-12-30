import 'server-only';

import type { OrderLineStatus, Prisma } from '@prisma/client';
import type { Tx } from '@/lib/db';
import { ConflictError, DomainError, ValidationError, VersionConflictError } from '@/lib/errors';
import { dec, money } from '@/lib/money';
import { applyMovements, validateMovements } from '@/features/inventory/server';
import type { MovementInput } from '@/features/inventory/shared';
import { canTransitionLine, deriveOrderStatus, RESERVING_LINE_STATUSES } from '@/features/orders/domain/policies/order-status.policy';
import { recalculateOrderFinancials } from '@/features/financials/server';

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
  reference: { id: string; number?: string | null; lineId?: string | null; reason?: string | null; operationId?: string | null };
}): MovementInput | null {
  const { from, to, quantity, stockItemId } = input;
  const base = {
    stockItemId,
    quantity,
    // An order status movement always points at its order line (policy §2.2).
    referenceType: 'ORDER' as const,
    referenceId: input.reference.id,
    referenceNumber: input.reference.number ?? null,
    orderLineId: input.reference.lineId ?? null,
    operationId: input.reference.operationId ?? null,
    reason: input.reference.reason ?? null,
  };
  const orderStore = input.orderStoreId;
  const transitStore = input.transitStoreId;

  const reserving = new Set<OrderLineStatus>(RESERVING_LINE_STATUSES);
  const reservingFrom = reserving.has(from);
  const reservingTo = reserving.has(to);
  const release: MovementInput = { ...base, sourceBucket: 'BOOKED', destinationBucket: 'AVAILABLE', sourceStoreId: orderStore, destinationStoreId: orderStore, type: 'ORDER_STATUS' };
  const reserve: MovementInput = { ...base, sourceBucket: 'AVAILABLE', destinationBucket: 'BOOKED', sourceStoreId: orderStore, destinationStoreId: orderStore, type: 'ORDER_STATUS' };

  /*
   * §7 in order.
   *
   * Both statuses reserving, or both not reserving, means the reservation does
   * not change: Pending ↔ Confirmed, Pre-order ↔ On hold, and the courier
   * booking Confirmed → Ready to dispatch all move no stock. The one reserving
   * move that is not a release is a return or exchange being received back into
   * Available, which is handled with the outcomes below.
   */
  if (reservingFrom && reservingTo) return null;
  if (reservingTo && !reservingFrom) {
    // On hold / Pre-order / Cancelled → Pending, Confirmed or Ready to dispatch.
    return reserve;
  }

  switch (to) {
    case 'ON_HOLD':
    case 'PRE_ORDER':
    case 'CANCELLED':
      // Leaving a reservation without shipping: the units return to Available.
      return reservingFrom ? release : null;
    case 'DISPATCHED':
      // The physical handover: the reserved units are with the courier.
      return { ...base, sourceBucket: 'BOOKED', destinationBucket: 'OUTGOING_TRANSIT', sourceStoreId: orderStore, destinationStoreId: orderStore, type: 'ORDER_STATUS' };
    case 'DELIVERED':
      if (from === 'RETURN_PROCESSING' || from === 'EXCHANGE_PROCESSING') {
        // Correction: back to Delivered without a physical receipt.
        return { ...base, sourceBucket: 'INCOMING_TRANSIT', destinationBucket: 'COMPLETE', sourceStoreId: transitStore, destinationStoreId: orderStore, type: 'ORDER_STATUS' };
      }
      return { ...base, sourceBucket: 'OUTGOING_TRANSIT', destinationBucket: 'COMPLETE', sourceStoreId: orderStore, destinationStoreId: orderStore, type: 'ORDER_STATUS' };
    case 'RETURN_PROCESSING':
      if (from === 'DISPATCHED') {
        // The parcel comes back before it was ever delivered.
        return { ...base, sourceBucket: 'OUTGOING_TRANSIT', destinationBucket: 'INCOMING_TRANSIT', sourceStoreId: orderStore, destinationStoreId: transitStore, type: 'ORDER_STATUS' };
      }
      // A delivered unit begins its return from Complete.
      return { ...base, sourceBucket: 'COMPLETE', destinationBucket: 'INCOMING_TRANSIT', sourceStoreId: orderStore, destinationStoreId: transitStore, type: 'ORDER_STATUS' };
    case 'RETURNED':
      if (from === 'DISPATCHED') {
        // Direct courier return: only after physical receipt and inspection has
        // been confirmed by the return-aware service.
        return { ...base, sourceBucket: 'OUTGOING_TRANSIT', destinationBucket: 'AVAILABLE', sourceStoreId: orderStore, destinationStoreId: transitStore, type: 'ORDER_STATUS' };
      }
      return { ...base, sourceBucket: 'INCOMING_TRANSIT', destinationBucket: 'AVAILABLE', sourceStoreId: transitStore, destinationStoreId: transitStore, type: 'ORDER_STATUS' };
    case 'DAMAGED':
      return { ...base, sourceBucket: 'INCOMING_TRANSIT', destinationBucket: 'DAMAGED', sourceStoreId: transitStore, destinationStoreId: transitStore, type: 'ORDER_STATUS' };
    case 'LOST':
      // Lost before receipt, or a delivered unit lost on the way back.
      return { ...base, sourceBucket: from === 'RETURN_PROCESSING' ? 'INCOMING_TRANSIT' : 'COMPLETE', destinationBucket: 'LOST', sourceStoreId: transitStore, destinationStoreId: transitStore, type: 'ORDER_STATUS' };
    case 'EXCHANGE_PROCESSING':
      return { ...base, sourceBucket: 'COMPLETE', destinationBucket: 'INCOMING_TRANSIT', sourceStoreId: orderStore, destinationStoreId: transitStore, type: 'EXCHANGE' };
    case 'EXCHANGED':
      return { ...base, sourceBucket: 'INCOMING_TRANSIT', destinationBucket: 'AVAILABLE', sourceStoreId: transitStore, destinationStoreId: transitStore, type: 'EXCHANGE' };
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
  let movedReturned = movedCounter(line.returnedQuantity);
  let movedExchanged = movedCounter(line.exchangedQuantity);
  // The two active commitments together can never exceed the moved quantity;
  // keep the partition internally consistent even when rounding both shares.
  while (movedReturned + movedExchanged > moved) {
    if (movedReturned >= movedExchanged) movedReturned -= 1;
    else movedExchanged -= 1;
  }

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
      /** An authorized correction: it may leave a status the matrix locks. */
      correction?: boolean;
    }>;
    reason: string;
    /** Groups every movement of this one status change (policy §2.1). */
    operationId?: string | null;
    /**
     * Set when the whole order is moving, so every line takes the same
     * order-level status. Order-level statuses have no line-level edge (policy
     * §1, §4.1); the permission to assign them comes from moving the order, and
     * the caller has already checked the order-level matrix.
     */
    orderLevelMove?: boolean;
    /** The movement was posted during an earlier legacy Ready Parcel confirmation. */
    skipInventoryMovements?: boolean;
    /** Ready Parcel already completed physical rack-out for Packaged lines. */
    suppressRackPendingUpdate?: boolean;
  },
): Promise<Array<{ lineId: string; from: OrderLineStatus; to: OrderLineStatus; quantity: number }>> {
  /*
   * Validate the whole batch, including every stock source, before splitting or
   * updating any order line. The caller still owns a transaction for true
   * atomicity, but this preflight also keeps a rejected shortage from leaving
   * partial line states on engines that do not implement rollback.
   */
  const stockMovements: MovementInput[] = [];
  for (const { line, request, correction } of input.transitions) {
    if (!Number.isInteger(request.quantity) || request.quantity <= 0) {
      throw new ValidationError('Enter a quantity greater than zero.');
    }
    if (request.quantity > line.quantity) {
      throw new DomainError(`Only ${line.quantity} unit(s) are available on that line.`, 'QUANTITY_EXCEEDS_LINE');
    }
    if (!input.orderLevelMove && !correction && !canTransitionLine(line.status, request.targetStatus)) {
      throw new DomainError(
        `A ${line.status.replaceAll('_', ' ').toLowerCase()} line cannot become ${request.targetStatus.replaceAll('_', ' ').toLowerCase()}.`,
        'INVALID_LINE_TRANSITION',
      );
    }
    const transitStoreId = request.transitStoreId ?? input.orderStoreId;
    const plan = input.skipInventoryMovements ? null : movementForLineTransition({
      stockItemId: line.stockItemId,
      from: line.status,
      to: request.targetStatus,
      quantity: request.quantity,
      transitStoreId,
      orderStoreId: input.orderStoreId,
      reference: {
        id: input.orderId,
        number: input.orderCode,
        lineId: line.id,
        reason: request.reason ?? input.reason,
        operationId: input.operationId ?? null,
      },
    });
    if (plan) stockMovements.push(plan);
  }
  await validateMovements(tx, stockMovements, { referenceLabel: input.orderCode });

  const results: Array<{ lineId: string; from: OrderLineStatus; to: OrderLineStatus; quantity: number }> = [];

  for (const entry of input.transitions) {
    const { line, request } = entry;
    if (!Number.isInteger(request.quantity) || request.quantity <= 0) {
      throw new ValidationError('Enter a quantity greater than zero.');
    }
    if (request.quantity > line.quantity) {
      throw new DomainError(`Only ${line.quantity} unit(s) are available on that line.`, 'QUANTITY_EXCEEDS_LINE');
    }
    if (!input.orderLevelMove && !entry.correction && !canTransitionLine(line.status, request.targetStatus)) {
      throw new DomainError(
        `A ${line.status.replaceAll('_', ' ').toLowerCase()} line cannot become ${request.targetStatus.replaceAll('_', ' ').toLowerCase()}.`,
        'INVALID_LINE_TRANSITION',
      );
    }
    const transitStoreId = request.transitStoreId ?? input.orderStoreId;

    const plan = input.skipInventoryMovements ? null : movementForLineTransition({
      stockItemId: line.stockItemId,
      from: line.status,
      to: request.targetStatus,
      quantity: request.quantity,
      transitStoreId,
      orderStoreId: input.orderStoreId,
      reference: {
        id: input.orderId,
        number: input.orderCode,
        lineId: line.id,
        reason: request.reason ?? input.reason,
        operationId: input.operationId ?? null,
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

    /*
     * Returned/exchanged counters track the units CURRENTLY committed to an
     * active return or exchange workflow on a line: entering processing
     * increments them, and every exit (Returned/Damaged/Lost, or the
     * correction back to Delivered) decrements. They are NOT lifetime totals.
     *
     * The adjustment must be derived from the target line AFTER any split
     * above: splitLineTx has already apportioned the pre-split counters
     * between the retained and moved rows, so writing values computed from
     * the caller's pre-split `line` would overwrite that partition with
     * stale totals (e.g. a restored Delivered unit would keep the returned
     * count of the units that stayed in processing).
     */
    const returnedDelta =
      request.targetStatus === 'RETURN_PROCESSING'
        ? request.quantity
        : request.targetStatus === 'RETURNED' || request.targetStatus === 'DAMAGED' || request.targetStatus === 'LOST' ||
            (request.targetStatus === 'DELIVERED' && line.status === 'RETURN_PROCESSING')
          ? -request.quantity
          : 0;
    const exchangedDelta =
      request.targetStatus === 'EXCHANGE_PROCESSING'
        ? request.quantity
        : request.targetStatus === 'DELIVERED' && line.status === 'EXCHANGE_PROCESSING'
          ? -request.quantity
          : 0;
    if (returnedDelta !== 0 || exchangedDelta !== 0) {
      const current = await tx.orderLine.findUniqueOrThrow({
        where: { id: targetLineId },
        select: { returnedQuantity: true, exchangedQuantity: true },
      });
      await tx.orderLine.update({
        where: { id: targetLineId },
        data: {
          ...(returnedDelta !== 0 ? { returnedQuantity: Math.max(0, current.returnedQuantity + returnedDelta) } : {}),
          ...(exchangedDelta !== 0 ? { exchangedQuantity: Math.max(0, current.exchangedQuantity + exchangedDelta) } : {}),
        },
      });
    }

    if (plan) {
      /*
       * A split moves the quantity on the line that now holds it, so the ledger
       * follows the new row; the parent link on the split keeps the trace (policy
       * §2.2 "order line splits").
       */
      await applyMovements(tx, [{ ...plan, orderLineId: targetLineId }], {
        actorId: context.userId,
        actorName: context.userName,
        isSystem: context.isSystem ?? false,
        referenceLabel: input.orderCode,
        suppressRackPendingUpdate: input.suppressRackPendingUpdate,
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

/**
 * Derives the header status from the current line quantities (policy §8.2).
 *
 * The derived transition is only written when this transaction has not already
 * recorded the same order-level transition: booking and dispatch workflows
 * write their own order-level history row, and a second writer path recording
 * the same logical event inside one transaction would otherwise persist the
 * activity twice (once attributed to the acting user and once stamped
 * `isSystem`). "Already recorded" is decided by PostgreSQL's `xmin` system
 * column: every row inserted inside the current transaction carries that
 * transaction's id, so only a same-transaction record of the identical
 * transition suppresses this write — a repeated transition in any later
 * transaction is a different `xmin` and always keeps its own row.
 */
export async function rederiveOrderStatus(
  tx: Tx,
  orderId: string,
  options: { user?: { id: string; name: string } | null; reason: string },
): Promise<{ from: string; to: string } | null> {
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    select: { id: true, code: true, storeId: true, status: true, version: true, deliveredAt: true },
  });
  // Ready Parcel remains a distinct persisted state while any active line is
  // still Packaged. Once a legitimate order-level release moves those lines to
  // On hold, Pre-order or Cancelled, derive the new header normally.
  const lines = await tx.orderLine.findMany({ where: { orderId }, select: { status: true, quantity: true } });
  if (order.status === 'PACKAGED' && lines.some((line) => line.status === 'PACKAGED')) return null;
  const derived = deriveOrderStatus(lines);
  if (derived === null) return null;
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

  // A row inserted earlier in this same transaction carries this transaction's
  // id in its `xmin` system column — compared against `txid_current()`'s low 32
  // bits. Matching on it means a second writer path recording the same logical
  // event in this workflow is not written twice, while a genuinely repeated
  // transition in a later transaction (a different `xmin`) always keeps its own
  // row.
  const alreadyRecorded = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "OrderStatusHistory"
    WHERE "orderId" = ${orderId}
      AND "scope" = 'ORDER'
      AND "orderLineId" IS NULL
      AND "fromStatus" = ${order.status}
      AND "toStatus" = ${derived}
      AND xmin::text::bigint = (txid_current() & 4294967295)
    LIMIT 1`;
  if (alreadyRecorded.length === 0) {
    await tx.orderStatusHistory.create({
      data: {
        orderId,
        fromStatus: order.status,
        toStatus: derived,
        scope: 'ORDER',
        reason: options.reason,
        // A derivation driven by a signed-in user is that user's own action and
        // is attributed to them; only an actorless derivation is system-generated.
        actorId: options.user?.id ?? null,
        actorName: options.user?.name ?? 'System',
        isSystem: !options.user,
      },
    });
  }
  return { from: order.status, to: derived };
}

export async function recalculateOrderProfitLoss(tx: Tx, orderId: string): Promise<void> {
  // P/L is no longer cached on the order; this refreshes settlement and flags
  // any payment-batch snapshot as stale. Kept as a named entry point because
  // line-level outcome commands already call it.
  await recalculateOrderFinancials(tx, orderId);
}
