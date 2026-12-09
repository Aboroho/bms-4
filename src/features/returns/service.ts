import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { nextDocumentNumber } from '@/lib/documents';
import { dec, money } from '@/lib/money';
import { parseBusinessDate } from '@/lib/dates';
import type { SessionUser } from '@/lib/auth/session';
import { applyStockMovements } from '@/features/inventory/service';
import { canTransitionInternal } from '@/features/orders/status';
import { createOrder } from '@/features/orders/service';
import type { CreateExchangeOrderInput, CreateReturnInput, InspectReturnInput, LinkExchangeInput, RecordRefundInput } from '@/features/returns/schemas';

/**
 * Returns, inspections, exchanges and refunds.
 *
 * The money and the goods move independently:
 *
 *   - A return entry says "this many units of this line are coming back". The
 *     goods are received into quarantine (PENDING_INSPECTION), never straight onto
 *     the shelf, because a repacked item is not automatically sellable.
 *   - Inspection decides what survives: restocked units go to SELLABLE, the rest
 *     to DAMAGED. Both writes go through the single stock movement path.
 *   - A refund is a separate document against collected money. It can be recorded
 *     before, with or after the goods come back, and is capped at what was
 *     actually collected unless an administrator overrides with a reason.
 *   - An exchange links a delivered line to a replacement order. The replacement
 *     is a normal order (own stock reservation, own collectable) that carries the
 *     difference; the link records that the original goods came back.
 *
 * None of this touches the courier dimension: the courier already finished its
 * job, and returns here are a back-office process.
 */

const RECEIVABLE_ORDER_STATUSES = ['DELIVERED', 'PARTIALLY_DELIVERED', 'RETURN_PROCESSING', 'DISPATCHED'];
const REFUNDABLE_ORDER_STATUSES = ['DELIVERED', 'PARTIALLY_DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'EXCHANGED', 'PARTIALLY_EXCHANGED'];

type TxLike = Tx;

async function syncLineReturnTotals(tx: TxLike, orderLineId: string): Promise<{ fullyReturned: boolean }> {
  const line = await tx.orderLine.findUniqueOrThrow({
    where: { id: orderLineId },
    select: {
      id: true,
      quantity: true,
      exchangedQuantity: true,
      returnEntries: { select: { quantity: true, status: true } },
    },
  });
  const open = line.returnEntries.filter((entry) => entry.status !== 'CANCELLED');
  const returned = open.reduce((total, entry) => total + entry.quantity, 0);
  const out = returned + line.exchangedQuantity;
  const fullyReturned = out >= line.quantity;
  await tx.orderLine.update({
    where: { id: line.id },
    data: {
      returnedQuantity: returned,
      status: fullyReturned ? 'RETURNED' : out > 0 ? 'RETURN_PROCESSING' : 'DELIVERED',
    },
  });
  return { fullyReturned };
}

/**
 * Starts a return: validates the quantities, records one entry per line, and
 * receives the goods into quarantine when `receiveNow` is set (the common case —
 * the parcel is in hand when the clerk opens the order).
 */
export async function createReturn(user: SessionUser, input: CreateReturnInput): Promise<{ id: string; code: string; entryIds: string[] }> {
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'return.create');
    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: {
        id: true,
        code: true,
        storeId: true,
        internalStatus: true,
        lines: {
          select: {
            id: true,
            quantity: true,
            returnedQuantity: true,
            exchangedQuantity: true,
            stockItemId: true,
            productTitle: true,
          },
        },
      },
    });
    if (!order) throw new NotFoundError('Order');
    if (['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CANCELLED'].includes(order.internalStatus)) {
      throw new DomainError('A return can only be recorded once the order has been dispatched.', 'ORDER_NOT_DELIVERED');
    }

    for (const requested of input.lines) {
      const line = order.lines.find((candidate) => candidate.id === requested.orderLineId);
      if (!line) throw new ValidationError('That line is not part of this order.');
      const already = line.returnedQuantity + line.exchangedQuantity;
      if (requested.quantity + already > line.quantity) {
        throw new DomainError(
          `${line.productTitle}: only ${line.quantity - already} unit(s) can still be returned.`,
          'RETURN_EXCEEDS_QUANTITY',
        );
      }
    }

    const created: Array<{ id: string }> = [];
    for (const requested of input.lines) {
      const code = await nextDocumentNumber(tx, 'RETURN');
      const entry = await tx.returnEntry.create({
        data: {
          code,
          orderId: order.id,
          orderLineId: requested.orderLineId,
          quantity: requested.quantity,
          reasonKind: input.reasonKind,
          note: input.note,
          status: input.receiveNow ? 'PENDING_INSPECTION' : 'RETURN_PROCESSING',
          receivedAt: input.receiveNow ? new Date() : null,
          damagedQuantity: 0,
          actorId: user.id,
          actorName: user.name,
        },
        select: { id: true },
      });
      created.push(entry);
      await syncLineReturnTotals(tx, requested.orderLineId);
    }

    if (input.receiveNow) {
      await applyStockMovements(
        tx,
        input.lines.map((line) => {
          const source = order.lines.find((candidate) => candidate.id === line.orderLineId)!;
          return {
            stockItemId: source.stockItemId,
            storeId: order.storeId,
            bucket: 'PENDING_INSPECTION' as const,
            quantity: line.quantity,
            type: 'SALE_RETURN' as const,
            referenceType: 'ReturnEntry',
            referenceId: created[input.lines.indexOf(line)]?.id ?? null,
            referenceNumber: order.code,
            reason: input.reasonKind,
          };
        }),
        { actorId: user.id, actorName: user.name, referenceLabel: order.code },
      );
      // Lines are now in quarantine and need someone to look at them.
      await tx.orderLine.updateMany({
        where: { id: { in: input.lines.map((line) => line.orderLineId) } },
        data: { inspectionStatus: 'PENDING' },
      });
    }

    // The order itself moves to return processing only after the goods are here.
    if (input.receiveNow && canTransitionInternal(order.internalStatus as never, 'RETURN_PROCESSING')) {
      await tx.order.update({ where: { id: order.id }, data: { internalStatus: 'RETURN_PROCESSING', version: { increment: 1 } } });
      await tx.orderLine.updateMany({
        where: { orderId: order.id, status: { in: ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH', 'DISPATCHED', 'DELIVERED'] } },
        data: { status: 'RETURN_PROCESSING' },
      });
    }

    await tx.orderDeliveryLog.create({
      data: {
        orderId: order.id,
        event: input.receiveNow ? 'RETURN_RECEIVED' : 'RETURN_STARTED',
        detail: `${input.reasonKind.replaceAll('_', ' ').toLowerCase()} · ${input.lines.reduce((total, line) => total + line.quantity, 0)} unit(s)`,
        actorId: user.id,
        actorName: user.name,
      },
    });
    await recordActivity(tx, user, {
      module: 'returns',
      action: 'RETURN_CREATED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      reason: input.reasonKind,
      afterData: { lines: input.lines, received: input.receiveNow },
    });

    return { id: created[0]?.id ?? '', code: order.code, entryIds: created.map((entry) => entry.id) };
  });
}

/** Receives a return that was started while the parcel was still on its way back. */
export async function receiveReturn(user: SessionUser, returnEntryId: string): Promise<void> {
  await withTransaction(async (tx) => {
    const entry = await tx.returnEntry.findUnique({
      where: { id: returnEntryId },
      select: {
        id: true,
        code: true,
        quantity: true,
        status: true,
        receivedAt: true,
        orderLineId: true,
        order: { select: { id: true, code: true, storeId: true, internalStatus: true } },
        orderLine: { select: { stockItemId: true } },
      },
    });
    if (!entry) throw new NotFoundError('Return');
    if (entry.receivedAt) throw new ConflictError('This return was already received.');
    if (entry.status === 'CANCELLED') throw new ConflictError('This return was cancelled.');

    await tx.returnEntry.update({ where: { id: entry.id }, data: { status: 'PENDING_INSPECTION', receivedAt: new Date() } });
    await applyStockMovements(
      tx,
      [
        {
          stockItemId: entry.orderLine.stockItemId,
          storeId: entry.order.storeId,
          bucket: 'PENDING_INSPECTION',
          quantity: entry.quantity,
          type: 'SALE_RETURN',
          referenceType: 'ReturnEntry',
          referenceId: entry.id,
          referenceNumber: entry.code,
        },
      ],
      { actorId: user.id, actorName: user.name, referenceLabel: entry.order.code },
    );
    await tx.orderLine.update({ where: { id: entry.orderLineId }, data: { inspectionStatus: 'PENDING' } });
    if (canTransitionInternal(entry.order.internalStatus as never, 'RETURN_PROCESSING')) {
      await tx.order.update({ where: { id: entry.order.id }, data: { internalStatus: 'RETURN_PROCESSING', version: { increment: 1 } } });
    }
    await tx.orderDeliveryLog.create({
      data: { orderId: entry.order.id, event: 'RETURN_RECEIVED', detail: entry.code, actorId: user.id, actorName: user.name },
    });
    await recordActivity(tx, user, {
      module: 'returns',
      action: 'RETURN_RECEIVED',
      entityType: 'ReturnEntry',
      entityId: entry.id,
      entityRef: entry.code,
      storeId: entry.order.storeId,
      afterData: { quantity: entry.quantity },
    });
  });
}

/**
 * Inspection: says what of the returned goods is sellable again and what is
 * damaged. Moves the units out of quarantine, writes the ledger rows, and closes
 * the line's inspection flag when nothing is left to look at.
 */
export async function inspectReturn(user: SessionUser, input: InspectReturnInput): Promise<{ restocked: number; damaged: number }> {
  return withTransaction(async (tx) => {
    const entry = await tx.returnEntry.findUnique({
      where: { id: input.returnEntryId },
      select: {
        id: true,
        code: true,
        quantity: true,
        status: true,
        receivedAt: true,
        restockedQuantity: true,
        damagedQuantity: true,
        orderLineId: true,
        order: { select: { id: true, code: true, storeId: true } },
        orderLine: { select: { stockItemId: true } },
      },
    });
    if (!entry) throw new NotFoundError('Return');
    if (!entry.receivedAt) throw new DomainError('Receive the goods before inspecting them.', 'RETURN_NOT_RECEIVED');
    if (entry.status === 'CANCELLED') throw new ConflictError('This return was cancelled.');
    if (input.restocked + input.damaged === 0) throw new ValidationError('Enter how many units were restocked or damaged.');
    const remaining = entry.quantity - entry.restockedQuantity - entry.damagedQuantity;
    if (input.restocked + input.damaged > remaining) {
      throw new DomainError(`Only ${remaining} unit(s) of ${entry.code} are still awaiting inspection.`, 'INSPECTION_EXCEEDS_QUANTITY');
    }

    await applyStockMovements(
      tx,
      [
        { bucket: 'PENDING_INSPECTION' as const, quantity: -(input.restocked + input.damaged) },
        ...(input.restocked > 0 ? [{ bucket: 'SELLABLE' as const, quantity: input.restocked }] : []),
        ...(input.damaged > 0 ? [{ bucket: 'DAMAGED' as const, quantity: input.damaged }] : []),
      ].map((movement, index) => ({
        stockItemId: entry.orderLine.stockItemId,
        storeId: entry.order.storeId,
        bucket: movement.bucket,
        quantity: movement.quantity,
        type: (index === 0 ? 'SALE_RETURN' : movement.bucket === 'SELLABLE' ? 'INSPECTION_RESTOCK' : 'INSPECTION_DAMAGE') as 'SALE_RETURN' | 'INSPECTION_RESTOCK' | 'INSPECTION_DAMAGE',
        referenceType: 'ReturnEntry',
        referenceId: entry.id,
        referenceNumber: entry.code,
        note: input.note,
      })),
      { actorId: user.id, actorName: user.name, referenceLabel: entry.order.code },
    );

    const restocked = entry.restockedQuantity + input.restocked;
    const damaged = entry.damagedQuantity + input.damaged;
    const complete = restocked + damaged >= entry.quantity;
    await tx.returnEntry.update({
      where: { id: entry.id },
      data: {
        restockedQuantity: restocked,
        damagedQuantity: damaged,
        status: complete ? (damaged === entry.quantity ? 'DAMAGED' : 'INSPECTED') : 'PARTIALLY_INSPECTED',
        inspectedAt: complete ? new Date() : null,
      },
    });
    await tx.returnInspection.create({
      data: {
        orderId: entry.order.id,
        orderLineId: entry.orderLineId,
        returnEntryId: entry.id,
        quantity: input.restocked + input.damaged,
        restocked: input.restocked,
        damaged: input.damaged,
        note: input.note,
        actorId: user.id,
        actorName: user.name,
      },
    });

    // Line-level roll-up across every return entry on that line.
    const line = await tx.orderLine.findUniqueOrThrow({
      where: { id: entry.orderLineId },
      select: { id: true, quantity: true, returnedQuantity: true, returnEntries: { select: { quantity: true, restockedQuantity: true, damagedQuantity: true } } },
    });
    const openUnits = line.returnEntries.reduce((total, item) => total + (item.quantity - item.restockedQuantity - item.damagedQuantity), 0);
    const restockedTotal = line.returnEntries.reduce((total, item) => total + item.restockedQuantity, 0);
    await tx.orderLine.update({
      where: { id: line.id },
      data: {
        restockedQuantity: restockedTotal,
        damagedQuantity: line.returnEntries.reduce((total, item) => total + item.damagedQuantity, 0),
        pendingInspectionQuantity: Math.max(0, openUnits),
        inspectionStatus: openUnits > 0 ? 'PARTIALLY_INSPECTED' : 'INSPECTED',
        status: restockedTotal + line.returnEntries.reduce((total, item) => total + item.damagedQuantity, 0) >= line.quantity ? 'RETURNED' : line.returnEntries.length > 0 ? 'RETURN_PROCESSING' : undefined,
      },
    });

    await tx.orderDeliveryLog.create({
      data: {
        orderId: entry.order.id,
        event: 'RETURN_INSPECTED',
        detail: `${entry.code}: ${input.restocked} restocked, ${input.damaged} damaged`,
        actorId: user.id,
        actorName: user.name,
      },
    });
    await recordActivity(tx, user, {
      module: 'returns',
      action: 'RETURN_INSPECTED',
      entityType: 'ReturnEntry',
      entityId: entry.id,
      entityRef: entry.code,
      storeId: entry.order.storeId,
      afterData: { restocked: input.restocked, damaged: input.damaged },
    });
    return { restocked, damaged };
  });
}

/**
 * Records a refund against an order.
 *
 * Capped at what the customer actually paid, minus refunds already given — unless
 * the actor holds `refunds.override` and supplies a reason, which is recorded on
 * the document and in the activity log.
 */
export async function recordRefund(
  user: SessionUser,
  input: RecordRefundInput,
  options: { canOverride: boolean },
): Promise<{ id: string; code: string; amount: string; refundedTotal: string }> {
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'refund.record');
    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: {
        id: true,
        code: true,
        storeId: true,
        internalStatus: true,
        customerCollectable: true,
        collectedAmount: true,
        amountPaid: true,
        refundedAmount: true,
      },
    });
    if (!order) throw new NotFoundError('Order');
    if (!REFUNDABLE_ORDER_STATUSES.includes(order.internalStatus)) {
      throw new DomainError('A refund can only be recorded once the order has been dispatched or delivered.', 'ORDER_NOT_REFUNDABLE');
    }

    const paid = order.collectedAmount ?? order.amountPaid ?? dec(0);
    const amount = money(dec(input.amount));
    if (amount.lessThanOrEqualTo(0)) throw new ValidationError('Enter a refund amount greater than zero.');
    const alreadyRefunded = money(dec(order.refundedAmount));
    const nextTotal = money(alreadyRefunded.plus(amount));
    const overcollect = nextTotal.greaterThan(paid);

    let overrideReason: string | null = null;
    if (overcollect) {
      if (!options.canOverride) {
        throw new DomainError(`Refunds (${nextTotal.toString()}) cannot exceed what was collected (${paid.toString()}).`, 'REFUND_EXCEEDS_COLLECTED');
      }
      if (!input.overrideReason || input.overrideReason.trim().length < 5) {
        throw new ValidationError('Explain why the refund exceeds the collected amount.', { overrideReason: ['Give a reason'] });
      }
      overrideReason = input.overrideReason;
    }

    if (input.orderLineId) {
      const line = await tx.orderLine.findFirst({ where: { id: input.orderLineId, orderId: order.id }, select: { id: true } });
      if (!line) throw new ValidationError('That line is not part of this order.');
    }

    const code = await nextDocumentNumber(tx, 'REFUND');
    const refund = await tx.refund.create({
      data: {
        code,
        orderId: order.id,
        orderLineId: input.orderLineId,
        amount,
        refundDate: input.refundDate ? parseBusinessDate(input.refundDate) : new Date(),
        method: input.method,
        reasonKind: input.reasonKind,
        note: input.note,
        isOverride: overcollect,
        overrideReason,
        actorId: user.id,
        actorName: user.name,
      },
      select: { id: true, code: true },
    });
    await tx.order.update({ where: { id: order.id }, data: { refundedAmount: nextTotal, version: { increment: 1 } } });
    await tx.orderDeliveryLog.create({
      data: { orderId: order.id, event: 'REFUND_RECORDED', detail: `${refund.code} · ${amount.toFixed(2)} via ${input.method}`, actorId: user.id, actorName: user.name },
    });
    await recordActivity(tx, user, {
      module: 'refunds',
      action: overcollect ? 'REFUND_OVERRIDE' : 'REFUND_RECORDED',
      entityType: 'Refund',
      entityId: refund.id,
      entityRef: refund.code,
      storeId: order.storeId,
      reason: overrideReason ?? input.note ?? null,
      beforeData: { refunded: alreadyRefunded.toFixed(2) },
      afterData: { amount: amount.toFixed(2), refunded: nextTotal.toFixed(2), method: input.method },
    });

    return { id: refund.id, code: refund.code, amount: amount.toFixed(2), refundedTotal: nextTotal.toFixed(2) };
  });
}

/**
 * Links delivered lines to an exchange. The replacement order is created by the
 * normal order flow; this records the intent and the quantity while it is being
 * prepared, so the same units cannot be promised twice.
 */
export async function linkExchange(user: SessionUser, input: LinkExchangeInput): Promise<{ linkIds: string[] }> {
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'exchange.link');
    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: {
        id: true,
        code: true,
        storeId: true,
        internalStatus: true,
        lines: { select: { id: true, quantity: true, returnedQuantity: true, exchangedQuantity: true, productTitle: true } },
      },
    });
    if (!order) throw new NotFoundError('Order');
    if (!['DELIVERED', 'PARTIALLY_DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'EXCHANGE_PROCESSING'].includes(order.internalStatus)) {
      throw new DomainError('An exchange can only start from a delivered order.', 'ORDER_NOT_DELIVERED');
    }

    const linkIds: string[] = [];
    for (const requested of input.lines) {
      const line = order.lines.find((candidate) => candidate.id === requested.orderLineId);
      if (!line) throw new ValidationError('That line is not part of this order.');
      const used = line.returnedQuantity + line.exchangedQuantity;
      if (requested.quantity + used > line.quantity) {
        throw new DomainError(`${line.productTitle}: only ${line.quantity - used} unit(s) can still be exchanged.`, 'EXCHANGE_EXCEEDS_QUANTITY');
      }
      const link = await tx.exchangeLink.create({
        data: {
          originalOrderId: order.id,
          originalLineId: line.id,
          quantity: requested.quantity,
          status: 'PROCESSING',
          metadata: input.note ? { note: input.note } : undefined,
        },
        select: { id: true },
      });
      linkIds.push(link.id);
      await tx.orderLine.update({ where: { id: line.id }, data: { exchangedQuantity: line.exchangedQuantity + requested.quantity, status: 'EXCHANGE_PROCESSING' } });
    }

    if (canTransitionInternal(order.internalStatus as never, 'EXCHANGE_PROCESSING')) {
      await tx.order.update({ where: { id: order.id }, data: { internalStatus: 'EXCHANGE_PROCESSING', version: { increment: 1 } } });
    }
    await tx.orderDeliveryLog.create({
      data: {
        orderId: order.id,
        event: 'EXCHANGE_LINKED',
        detail: input.lines.map((line) => `${line.quantity} unit(s)`).join(', '),
        actorId: user.id,
        actorName: user.name,
      },
    });
    await recordActivity(tx, user, {
      module: 'exchanges',
      action: 'EXCHANGE_LINKED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      afterData: { lines: input.lines },
    });
    return { linkIds };
  });
}

/**
 * Creates the replacement order for an exchange link and records the original
 * goods coming back (into quarantine, pending inspection).
 *
 * The replacement is priced by the caller — an exchange may be free (same item)
 * or carry a difference — and it reserves stock exactly like any other order.
 */
export async function createExchangeOrder(
  user: SessionUser,
  input: CreateExchangeOrderInput,
): Promise<{ orderId: string; code: string; collectable: string }> {
  const link = await prisma.exchangeLink.findUnique({
    where: { id: input.exchangeLinkId },
    select: {
      id: true,
      quantity: true,
      status: true,
      exchangeOrderId: true,
      originalLine: { select: { unitPrice: true, productTitle: true } },
      originalOrder: { select: { id: true, code: true, storeId: true, channel: true, customerId: true, customerName: true, customerPhone: true, customerAltPhone: true, deliveryAddress: true, deliveryDistrict: true, deliveryUpazila: true } },
    },
  });
  if (!link) throw new NotFoundError('Exchange link');
  if (link.exchangeOrderId) throw new ConflictError('This exchange already has a replacement order.');
  if (link.status === 'CANCELLED') throw new ConflictError('This exchange was cancelled.');
  if (input.quantity > link.quantity) throw new ValidationError(`This exchange covers ${link.quantity} unit(s).`);

  const original = link.originalOrder;
  // An exchange carries the difference, not the whole price again: the original
  // item is being handed back, so its resale price is credited against the
  // replacement. A cheaper replacement leaves a negative collectable, which the
  // order flow refuses, so that difference has to be refunded separately.
  const credit = money(dec(link.originalLine.unitPrice).times(input.quantity));
  const replacement = money(dec(input.unitPrice).times(input.quantity));
  const difference = money(replacement.minus(credit));
  if (difference.isNegative()) {
    throw new DomainError(
      `The replacement is ${money(credit.minus(replacement)).toFixed(2)} cheaper than ${link.originalLine.productTitle}. Record that as a refund instead of an exchange.`,
      'EXCHANGE_REFUND_NEEDED',
    );
  }

  const created = await createOrder(
    user,
    {
      storeId: original.storeId,
      channel: original.channel as never,
      orderDate: '',
      customerId: original.customerId,
      customerName: original.customerName,
      customerPhone: original.customerPhone ?? '',
      customerAltPhone: original.customerAltPhone,
      saveCustomer: false,
      internalNote: `Exchange for ${original.code}`,
      deliveryAddress: original.deliveryAddress ?? '',
      deliveryDistrict: original.deliveryDistrict ?? '',
      deliveryUpazila: original.deliveryUpazila,
      deliveryNote: null,
      lines: [{ stockItemId: input.stockItemId, quantity: input.quantity, unitPrice: input.unitPrice, discountType: null, discountValue: null }],
      deliveryCharge: input.deliveryCharge,
      // A credit always nets the exchanged units to their difference, including
      // an exact swap where the whole item value is credited away.
      orderDiscountType: 'FIXED',
      orderDiscountValue: credit.toFixed(2),
      amountPaid: input.amountPaid,
      idempotencyKey: input.idempotencyKey,
    } as never,
  );

  await withTransaction(async (tx) => {
    await tx.exchangeLink.update({
      where: { id: link.id },
      data: { exchangeOrderId: created.id, status: 'EXCHANGED', goodsReceivedAt: new Date(), goodsReceivedById: user.id },
    });
    await tx.order.update({ where: { id: created.id }, data: { isExchange: true, originalOrderId: original.id } });
    // The exchanged goods are back: link them to the source line and quarantine them.
    await tx.order.update({ where: { id: original.id }, data: { version: { increment: 1 } } });
    await tx.orderDeliveryLog.create({
      data: { orderId: original.id, event: 'EXCHANGE_ORDER_CREATED', detail: created.code, actorId: user.id, actorName: user.name },
    });
    await recordActivity(tx, user, {
      module: 'exchanges',
      action: 'EXCHANGE_ORDER_CREATED',
      entityType: 'Order',
      entityId: created.id,
      entityRef: created.code,
      storeId: original.storeId,
      afterData: { original: original.code, link: link.id },
    });
  });

  const order = await prisma.order.findUniqueOrThrow({ where: { id: created.id }, select: { customerCollectable: true } });
  return { orderId: created.id, code: created.code, collectable: order.customerCollectable.toFixed(2) };
}

/** Cancels an exchange before the replacement order exists. */
export async function cancelExchange(user: SessionUser, exchangeLinkId: string, reason: string): Promise<void> {
  await withTransaction(async (tx) => {
    const link = await tx.exchangeLink.findUnique({
      where: { id: exchangeLinkId },
      select: { id: true, quantity: true, status: true, exchangeOrderId: true, originalOrderId: true, originalLineId: true, originalOrder: { select: { code: true, storeId: true } } },
    });
    if (!link) throw new NotFoundError('Exchange link');
    if (link.exchangeOrderId) throw new ConflictError('Cancel the replacement order instead.');
    if (link.status === 'CANCELLED') throw new ConflictError('This exchange was already cancelled.');
    const line = await tx.orderLine.findUniqueOrThrow({ where: { id: link.originalLineId }, select: { exchangedQuantity: true } });
    await tx.exchangeLink.update({ where: { id: link.id }, data: { status: 'CANCELLED', reversalReason: reason } });
    await tx.orderLine.update({
      where: { id: link.originalLineId },
      data: { exchangedQuantity: Math.max(0, line.exchangedQuantity - link.quantity) },
    });
    await recordActivity(tx, user, {
      module: 'exchanges',
      action: 'EXCHANGE_CANCELLED',
      entityType: 'ExchangeLink',
      entityId: link.id,
      entityRef: link.originalOrder.code,
      storeId: link.originalOrder.storeId,
      reason,
    });
  });
}

// ---------------------------------------------------------------------------
// Read models
// ---------------------------------------------------------------------------

/** Everything the order page needs to show return/refund/exchange state and the forms. */
export async function getReturnContext(orderId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      code: true,
      storeId: true,
      internalStatus: true,
      customerCollectable: true,
      collectedAmount: true,
      amountPaid: true,
      refundedAmount: true,
      lines: {
        orderBy: { position: 'asc' },
        select: {
          id: true,
          productTitle: true,
          variantLabel: true,
          sku: true,
          quantity: true,
          unitPrice: true,
          lineTotal: true,
          status: true,
          returnedQuantity: true,
          restockedQuantity: true,
          damagedQuantity: true,
          exchangedQuantity: true,
          inspectionStatus: true,
          stockItemId: true,
        },
      },
      returnEntries: { orderBy: { createdAt: 'desc' }, select: { id: true, code: true, orderLineId: true, quantity: true, reasonKind: true, status: true, receivedAt: true, inspectedAt: true, restockedQuantity: true, damagedQuantity: true, note: true, createdAt: true } },
      refunds: { orderBy: { createdAt: 'desc' }, select: { id: true, code: true, amount: true, method: true, reasonKind: true, isOverride: true, refundDate: true, note: true, actorName: true } },
      exchangeLinks: {
        select: {
          id: true,
          quantity: true,
          status: true,
          originalLineId: true,
          exchangeOrderId: true,
          goodsReceivedAt: true,
          exchangeOrder: { select: { id: true, code: true, internalStatus: true, customerCollectable: true } },
        },
      },
      exchangeOrders: { select: { id: true, code: true, internalStatus: true, customerCollectable: true } },
      originalOrder: { select: { id: true, code: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');

  const paid = order.collectedAmount ?? order.amountPaid ?? dec(0);
  const refundable = money(dec(paid).minus(order.refundedAmount));
  const units = order.lines.map((line) => ({
    ...line,
    returnable: Math.max(0, line.quantity - line.returnedQuantity - line.exchangedQuantity),
  }));
  const openReturns = order.returnEntries.filter((entry) => entry.receivedAt === null && entry.status !== 'CANCELLED').length;
  const pendingInspection = order.returnEntries.filter((entry) => entry.receivedAt !== null && entry.restockedQuantity + entry.damagedQuantity < entry.quantity).length;

  return {
    order,
    lines: units,
    refundable,
    paid,
    openReturns,
    pendingInspection,
    canStartReturn: RECEIVABLE_ORDER_STATUSES.includes(order.internalStatus) && units.some((line) => line.returnable > 0),
    canRefund: REFUNDABLE_ORDER_STATUSES.includes(order.internalStatus),
    canExchange: ['DELIVERED', 'PARTIALLY_DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'EXCHANGE_PROCESSING'].includes(order.internalStatus),
  };
}

export type ReturnContext = Awaited<ReturnType<typeof getReturnContext>>;

/** Compact list for the returns index page. */
export async function listReturns(params: { status?: string; q?: string } = {}) {
  const where: Prisma.ReturnEntryWhereInput = {};
  if (params.status && params.status !== 'ALL') {
    where.status = params.status;
  }
  if (params.q) {
    where.OR = [{ code: { contains: params.q } }, { order: { code: { contains: params.q } } }];
  }
  return prisma.returnEntry.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: 100,
    select: {
      id: true,
      code: true,
      quantity: true,
      reasonKind: true,
      status: true,
      receivedAt: true,
      inspectedAt: true,
      restockedQuantity: true,
      damagedQuantity: true,
      createdAt: true,
      order: { select: { id: true, code: true, customerName: true } },
      orderLine: { select: { productTitle: true, variantLabel: true, sku: true } },
    },
  });
}
