import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { recordActivity } from '@/lib/activity';
import { dec } from '@/lib/money';
import { parseBusinessDate } from '@/lib/dates';
import { actorFromUser, applyLineTransition, recalculateOrderStatus } from '@/features/orders/transition-service';
import { lockBalancesFor, postMovements } from '@/features/inventory/movement-service';
import type { SessionUser } from '@/lib/auth/session';
import { assertPermission, assertStoreAccess } from '@/lib/authz';

/**
 * Exchange workflow.
 *
 * Creating a linked exchange order:
 *   1. splits the original line so exactly the exchanged quantity is in
 *      EXCHANGE_PROCESSING (a partial exchange never touches the rest),
 *   2. moves that quantity COMPLETE -> INCOMING_TRANSIT (the original goods are
 *      expected back),
 *   3. creates a replacement order with its own line(s) and full lifecycle.
 *
 * Completing (original goods physically received and accepted):
 *   EXCHANGE_PROCESSING -> EXCHANGED, movement INCOMING_TRANSIT -> ON_HAND.
 * The replacement order keeps its own status: if it has been delivered, the
 * replacement units are in COMPLETE.
 *
 * Cancelling before completion:
 *   EXCHANGE_PROCESSING -> DELIVERED, movement INCOMING_TRANSIT -> COMPLETE, and
 *   the replacement order is cancelled line by line.
 *
 * The `OrderExchange` row records the full audit trail of the operation.
 */

export type CreateExchangeInput = {
  originalOrderId: string;
  originalLineId: string;
  quantity: number;
  reason?: string | null;
  /** Replacement line(s): a variant per line with quantity. */
  replacementLines: Array<{ variantId: string; quantity: number; unitPrice: string }>;
  deliveryAddress?: string | null;
  deliveryDistrict?: string | null;
  deliveryUpazila?: string | null;
  deliveryNote?: string | null;
  deliveryCharge?: string;
  idempotencyKey?: string;
};

export async function createExchange(user: SessionUser, input: CreateExchangeInput): Promise<{ exchangeId: string; replacementOrderId: string; code: string }> {
  assertPermission(user, 'exchanges.create');
  const actor = actorFromUser(user);
  return withTransaction(async (tx) => {
    const originalRows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM \`Order\` WHERE id = ${input.originalOrderId} FOR UPDATE`;
    if (!originalRows[0]) throw new NotFoundError('Order');
    const original = await tx.order.findUnique({ where: { id: input.originalOrderId }, include: { lines: true } });
    if (!original) throw new NotFoundError('Order');
    const line = original.lines.find((candidate) => candidate.id === input.originalLineId);
    if (!line) throw new ValidationError('Choose a line from this order.');
    if (line.status !== 'DELIVERED') {
      throw new DomainError('Only delivered quantities can be exchanged.', 'LINE_NOT_DELIVERED');
    }
    if (!Number.isInteger(input.quantity) || input.quantity <= 0 || input.quantity > line.quantity) {
      throw new ValidationError(`Choose a quantity between 1 and ${line.quantity}.`);
    }
    if (input.replacementLines.length === 0) throw new ValidationError('Add at least one replacement product.');

    const code = await nextDocumentNumber(tx, 'EXCHANGE_RETURN');
    const exchange = await tx.orderExchange.create({
      data: {
        code,
        originalOrderId: original.id,
        originalLineId: line.id,
        quantity: input.quantity,
        reason: input.reason?.trim() || null,
        actorId: user.id,
        actorName: user.name,
      },
      select: { id: true, code: true },
    });

    // Move exactly the exchanged quantity to EXCHANGE_PROCESSING.
    const transition = await applyLineTransition(tx, actor, {
      orderLineId: line.id,
      to: 'EXCHANGE_PROCESSING',
      quantity: input.quantity,
      reason: input.reason?.trim() || 'Exchange started',
      viaExchange: true,
      reference: { type: 'EXCHANGE', id: exchange.id, number: exchange.code },
    });

    // Replacement order. Its lines start PENDING (like any order), linked to the
    // original line for traceability.
    const replacementVariants = await tx.productVariant.findMany({
      where: { id: { in: input.replacementLines.map((candidate) => candidate.variantId) } },
      select: {
        id: true,
        sku: true,
        label: true,
        imageUrl: true,
        product: { select: { title: true, primaryImage: true } },
        attributes: { select: { attributeValue: { select: { value: true } } } },
      },
    });
    if (replacementVariants.length !== input.replacementLines.length) throw new ValidationError('One or more replacement products no longer exist.');
    const replacementCode = await nextDocumentNumber(tx, 'ORDER');
    const replacementLines = input.replacementLines.map((candidate) => {
      const variant = replacementVariants.find((entry) => entry.id === candidate.variantId)!;
      const unitPrice = dec(candidate.unitPrice);
      return {
        variantId: candidate.variantId,
        productTitle: variant.product.title,
        variantLabel: variant.label,
        sku: variant.sku,
        imageUrl: variant.imageUrl ?? variant.product.primaryImage,
        listPrice: unitPrice,
        attributesSnapshot: variant.attributes.map((attribute) => attribute.attributeValue.value) as never,
        quantity: candidate.quantity,
        unitPrice,
        lineDiscount: dec(0),
        lineTotal: unitPrice.times(candidate.quantity),
        // Widened: the replacement may become a pre-order if stock is short.
        status: 'PENDING' as 'PENDING' | 'PRE_ORDER',
        exchangeOfLineId: line.id,
      };
    });
    // The replacement order is a normal order: reserve its stock if available,
    // otherwise leave the lines as pre-orders so staff can confirm later.
    const availability = await lockBalancesFor(
      tx,
      replacementLines.map((line) => line.variantId),
      original.storeId,
      ['ON_HAND', 'BOOKED'],
    );
    const canReserve = replacementLines.every(
      (line) => line.quantity <= (availability.get(`${line.variantId}|ON_HAND`) ?? 0) - (availability.get(`${line.variantId}|BOOKED`) ?? 0),
    );
    for (const line of replacementLines) line.status = canReserve ? 'PENDING' : 'PRE_ORDER';

    const gross = replacementLines.reduce((sum, candidate) => sum.plus(candidate.lineTotal), dec(0));
    const deliveryCharge = dec(input.deliveryCharge ?? '0');
    const replacement = await tx.order.create({
      data: {
        code: replacementCode,
        channel: original.channel,
        storeId: original.storeId,
        orderDate: input.deliveryAddress === undefined ? new Date() : parseBusinessDate(
          new Date().toISOString().slice(0, 10),
        ),
        derivedStatus: 'PENDING',
        isExchange: true,
        customerId: original.customerId,
        customerName: original.customerName,
        customerPhone: original.customerPhone,
        customerAltPhone: original.customerAltPhone,
        deliveryAddress: input.deliveryAddress ?? original.deliveryAddress,
        deliveryDistrict: input.deliveryDistrict ?? original.deliveryDistrict,
        deliveryUpazila: input.deliveryUpazila ?? original.deliveryUpazila,
        deliveryNote: input.deliveryNote ?? original.deliveryNote,
        internalNote: `Exchange for ${original.code} (${exchange.code})`,
        grossAmount: gross,
        lineDiscountTotal: dec(0),
        orderDiscountAmount: dec(0),
        deliveryCharge,
        customerCollectable: gross.plus(deliveryCharge),
        createdById: user.id,
        createdByName: user.name,
        lines: { create: replacementLines },
      },
      select: { id: true, code: true },
    });

    if (canReserve) {
      await postMovements(
        tx,
        replacementLines.map((line) => ({
          variantId: line.variantId,
          from: { bucket: 'ON_HAND' as const, storeId: original.storeId },
          to: { bucket: 'BOOKED' as const, storeId: original.storeId },
          quantity: line.quantity,
          referenceType: 'ORDER' as const,
          referenceId: replacement.id,
          referenceNumber: replacement.code,
          reason: 'Exchange replacement: stock reserved',
        })),
        actor,
      );
      await recalculateOrderStatus(tx, replacement.id);
    }

    await tx.orderExchange.update({
      where: { id: exchange.id },
      data: { replacementOrderId: replacement.id },
    });

    await recalculateOrderStatus(tx, original.id);
    await recordActivity(tx, user, {
      module: 'exchanges',
      action: 'EXCHANGE_CREATED',
      entityType: 'OrderExchange',
      entityId: exchange.id,
      entityRef: exchange.code,
      storeId: original.storeId,
      afterData: { originalOrder: original.code, replacementOrder: replacement.code, quantity: input.quantity },
    });
    return { exchangeId: exchange.id, replacementOrderId: replacement.id, code: exchange.code };
  });
}

/** Original goods received and accepted: EXCHANGE_PROCESSING -> EXCHANGED. */
export async function completeExchange(user: SessionUser, input: { exchangeId: string; note?: string | null }): Promise<void> {
  assertPermission(user, 'exchanges.complete');
  const actor = actorFromUser(user);
  await withTransaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM OrderExchange WHERE id = ${input.exchangeId} FOR UPDATE`;
    if (!rows[0]) throw new NotFoundError('Exchange');
    const exchange = await tx.orderExchange.findUnique({ where: { id: input.exchangeId } });
    if (!exchange) throw new NotFoundError('Exchange');
    if (exchange.status === 'COMPLETED') throw new DomainError('This exchange is already complete.', 'ALREADY_COMPLETED');
    if (exchange.status === 'CANCELLED') throw new DomainError('This exchange was cancelled.', 'INVALID_STATUS');

    // Find the split line currently in EXCHANGE_PROCESSING for this order/variant.
    const candidates = await tx.orderLine.findMany({
      where: { orderId: exchange.originalOrderId, status: 'EXCHANGE_PROCESSING' },
      orderBy: { createdAt: 'desc' },
    });
    if (candidates.length === 0) throw new DomainError('There is no quantity awaiting receipt for this exchange.', 'INVALID_STATUS');
    const target = candidates.find((line) => line.quantity >= 1) ?? candidates[0];
    await applyLineTransition(tx, actor, {
      orderLineId: target.id,
      to: 'EXCHANGED',
      quantity: target.quantity,
      reason: input.note?.trim() || 'Original goods received and accepted',
      reference: { type: 'EXCHANGE', id: exchange.id, number: exchange.code },
    });
    await tx.orderExchange.update({
      where: { id: exchange.id },
      data: { status: 'COMPLETED', completedAt: new Date(), completedById: user.id, completedByName: user.name },
    });
    await recordActivity(tx, user, {
      module: 'exchanges',
      action: 'EXCHANGE_COMPLETED',
      entityType: 'OrderExchange',
      entityId: exchange.id,
      entityRef: exchange.code,
      reason: input.note || null,
    });
  });
}

/** Cancels an exchange before completion: original line returns to DELIVERED. */
export async function cancelExchange(user: SessionUser, input: { exchangeId: string; reason: string }): Promise<void> {
  assertPermission(user, 'exchanges.cancel');
  const actor = actorFromUser(user);
  if (!input.reason || input.reason.trim().length < 5) {
    throw new ValidationError('A cancellation reason of at least 5 characters is required.', { reason: ['Provide a reason'] });
  }
  await withTransaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM OrderExchange WHERE id = ${input.exchangeId} FOR UPDATE`;
    if (!rows[0]) throw new NotFoundError('Exchange');
    const exchange = await tx.orderExchange.findUnique({ where: { id: input.exchangeId } });
    if (!exchange) throw new NotFoundError('Exchange');
    if (exchange.status === 'COMPLETED') {
      throw new DomainError('This exchange is complete. Use the authorized correction process instead.', 'EXCHANGE_COMPLETED');
    }
    if (exchange.status === 'CANCELLED') throw new DomainError('This exchange is already cancelled.', 'INVALID_STATUS');

    const candidates = await tx.orderLine.findMany({
      where: { orderId: exchange.originalOrderId, status: 'EXCHANGE_PROCESSING' },
      orderBy: { createdAt: 'desc' },
    });
    if (candidates.length > 0) {
      await applyLineTransition(tx, actor, {
        orderLineId: candidates[0].id,
        to: 'DELIVERED',
        quantity: candidates[0].quantity,
        reason: `Exchange cancelled: ${input.reason.trim()}`,
        viaExchange: true,
        reference: { type: 'EXCHANGE', id: exchange.id, number: exchange.code },
      });
    }

    if (exchange.replacementOrderId) {
      const replacement = await tx.order.findUnique({ where: { id: exchange.replacementOrderId }, include: { lines: true } });
      if (replacement) {
        for (const line of replacement.lines.filter((candidate) => candidate.status !== 'CANCELLED')) {
          // Cancelling through the transition service applies whatever the
          // line's status implies (released reservation, reversed dispatch).
          // A delivered replacement cannot be cancelled; that is reported.
          if (line.status === 'DELIVERED' || line.status === 'EXCHANGED' || line.status === 'DAMAGED' || line.status === 'LOST') {
            throw new DomainError(
              'The replacement order has already been delivered, so this exchange cannot be cancelled. Use the authorized correction process.',
              'EXCHANGE_ALREADY_DISPATCHED',
            );
          }
          await applyLineTransition(tx, actor, {
            orderLineId: line.id,
            to: 'CANCELLED',
            quantity: line.quantity,
            reason: `Exchange cancelled: ${input.reason.trim()}`,
          });
        }
      }
    }

    await tx.orderExchange.update({
      where: { id: exchange.id },
      data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledReason: input.reason.trim() },
    });
    await recordActivity(tx, user, {
      module: 'exchanges',
      action: 'EXCHANGE_CANCELLED',
      entityType: 'OrderExchange',
      entityId: exchange.id,
      entityRef: exchange.code,
      reason: input.reason.trim(),
    });
  });
}

export async function listExchanges(originalOrderId: string) {
  return prisma.orderExchange.findMany({
    where: { originalOrderId },
    orderBy: { createdAt: 'desc' },
  });
}

export type { Tx, Prisma };
