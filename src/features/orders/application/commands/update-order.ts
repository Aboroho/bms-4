import 'server-only';
import { randomUUID } from 'node:crypto';
import type { OrderLineStatus, OrderStatus } from '@prisma/client';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { dec } from '@/lib/money';
import { businessDateKey } from '@/lib/dates';
import { normalizePhone } from '@/lib/validation/phone';
import { applyMovements } from '@/features/inventory/server';
import type { MovementInput } from '@/features/inventory/shared';
import { priceOrder } from '@/features/orders/domain/pricing';
import { PRE_DISPATCH_ORDER_STATUSES, lineStatusHoldsReservation, ORDER_STATUS_LABELS } from '@/features/orders/domain/status';
import { recalculateOrderFinancials, syncOrderCollectable } from '@/features/financials/server';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';
import type { UpdateOrderInput } from '@/features/orders/schemas/orders.schema';
import { normalizeDeliveryLocation } from '@/features/orders/schemas/orders.schema';
import { resolveOrderDeliveryCharge } from '@/features/orders/application/order-delivery';
import { assertOrderNotCancelledExchange } from '../../domain/policies/order-workflow.policy';
import { changeOrderStatus } from './change-order-status';
import { holdUntilNote, resolveHoldUntil, syncCustomerAddress } from './create-order';

export async function assertOrderEditable(user: SessionUser, orderId: string): Promise<void> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { storeId: true, status: true, isExchange: true, courierStatus: true, settlementStatus: true, consignment: { select: { id: true } } },
  });
  if (!order) throw new NotFoundError('Order');
  if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
  assertOrderNotCancelledExchange(order);
  if (!user.isAdministrator && !user.permissions.has('orders.edit')) {
    throw new ForbiddenError('You need the "orders.edit" permission to change this order.');
  }
  const afterDispatchRestricted =
    !STAFF_EDITABLE_ORDER.includes(order.status) ||
    order.courierStatus !== 'NOT_BOOKED' || Boolean(order.consignment) ||
    order.settlementStatus === 'SETTLED';
  if (!afterDispatchRestricted || user.isAdministrator || user.permissions.has('orders.edit_after_dispatch')) return;
  throw new DomainError(
    `A ${ORDER_STATUS_LABELS[order.status].toLowerCase()} order or courier-booked order can only be edited with the "orders.edit_after_dispatch" permission.`,
    'EDIT_REQUIRES_ADMIN',
  );
}

/**
 * Edits an order while its quantities are still pre-dispatch. Customer details
 * and money always stay editable (with the right permission); line quantities
 * only move while every line is pre-dispatch, and the reservation is adjusted
 * line behaviour.
 */
export async function updateOrder(user: SessionUser, rawInput: UpdateOrderInput): Promise<void> {
  if (!user.isAdministrator && !user.permissions.has('orders.edit')) {
    throw new ForbiddenError('You need the "orders.edit" permission to change this order.');
  }
  const canEditAfterDispatch = user.isAdministrator || user.permissions.has('orders.edit_after_dispatch');
  const input = normalizeDeliveryLocation(rawInput);
  await withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, `order.update.${input.orderId}`);
    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: {
        id: true,
        code: true,
        storeId: true,
        version: true,
        status: true,
        channel: true,
        isExchange: true,
        courierStatus: true,
        settlementStatus: true,
        customerId: true,
        holdUntil: true,
        deliveryCharge: true,
        deliveryDistrict: true,
        internalNote: true,
        lines: {
          select: {
            id: true, stockItemId: true, quantity: true, status: true, productTitle: true, variantLabel: true,
            sku: true, imageUrl: true, productType: true, listPrice: true, unitPrice: true, isPriceOverridden: true,
            discountType: true, discountValue: true, lineDiscount: true, lineTotal: true, productCostSnapshot: true, costSnapshotAt: true,
            returnedQuantity: true, exchangedQuantity: true,
            returnEntries: { select: { id: true } }, exchangeLinks: { select: { id: true } }, refunds: { select: { id: true } },
          },
        },
        consignment: { select: { id: true } },
      },
    });
    if (!order) throw new NotFoundError('Order');
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
    assertOrderNotCancelledExchange(order);
    if (order.version !== input.expectedVersion) throw new VersionConflictError('order');

    const dispatchedOrLater = !STAFF_EDITABLE_ORDER.includes(order.status);
    const courierBooked = order.courierStatus !== 'NOT_BOOKED' || Boolean(order.consignment);
    if ((dispatchedOrLater || courierBooked) && !canEditAfterDispatch) {
      throw new DomainError('This order has already been booked or dispatched. Editing requires the "orders.edit_after_dispatch" permission.', 'EDIT_AFTER_DISPATCH');
    }
    if (order.settlementStatus === 'SETTLED' && !canEditAfterDispatch) {
      throw new DomainError('Settled orders cannot be edited.', 'SETTLED_LOCKED');
    }
    if ((dispatchedOrLater || courierBooked || order.settlementStatus === 'SETTLED') && (input.reason?.trim().length ?? 0) < 5) {
      throw new ValidationError('An edit after dispatch, courier booking, or settlement requires a reason of at least 5 characters.', { reason: ['Required'] });
    }

    const holdUntil = resolveHoldUntil(input.holdUntil, order.holdUntil);
    const holdUntilDateKey = holdUntilKey(holdUntil);
    const noteInput = input.internalNote === undefined ? order.internalNote : input.internalNote;
    const internalNote = holdUntilNote(noteInput, holdUntilDateKey);
    const shouldTransitionToHold = Boolean(holdUntil) && order.status !== 'ON_HOLD' && order.status !== 'PRE_ORDER';
    if (shouldTransitionToHold && !PRE_DISPATCH_ORDER_STATUSES.includes(order.status)) {
      throw new ValidationError('A Hold until date can only be set on a pre-dispatch order.', { holdUntil: ['This order is no longer in a holdable workflow state.'] });
    }

    const requestedIds = input.lines.map((line) => line.stockItemId);
    if (new Set(requestedIds).size !== requestedIds.length) throw new ValidationError('Duplicate items on the order.', { lines: ['Duplicate item'] });
    /*
     * The delivery charge is re-derived from the order's own store and the
     * district being saved, exactly as it is at creation. Only an explicit,
     * permitted override can move it away from the store's rate.
     */
    /*
     * An edit that does not move the delivery location and leaves the amount
     * alone keeps the stored (historical) charge. Moving to another district,
     * or submitting a different amount, re-derives it from the store's rules.
     */
    const locationChanged = order.deliveryDistrict !== input.deliveryDistrict;
    const submittedMatchesStored = input.deliveryCharge != null && dec(input.deliveryCharge).equals(order.deliveryCharge);
    const delivery =
      !locationChanged && submittedMatchesStored && order.channel !== 'IN_STORE'
        ? { charge: order.deliveryCharge.toFixed(2), overridden: false, calculated: order.deliveryCharge.toFixed(2) }
        : await resolveOrderDeliveryCharge(tx, {
            user,
            storeId: order.storeId,
            district: input.deliveryDistrict,
            channel: order.channel,
            submitted: input.deliveryCharge,
            overrideRequested: input.deliveryChargeOverride === true,
            ecommerce: order.channel === 'WEBSITE',
          });
    const totals = priceOrder({ ...input, deliveryCharge: delivery.charge });
    const items = await tx.stockItem.findMany({
      where: { id: { in: requestedIds } },
      select: {
        id: true, sku: true, title: true, variantLabel: true, listPrice: true, sellingPrice: true,
        discountPrice: true, imageUrl: true, productId: true, currentCost: true,
        product: { select: { title: true, productType: true } },
        variant: { select: { attributes: { select: { attributeValue: { select: { value: true } } } } } },
      },
    });
    if (items.length !== requestedIds.length) throw new ValidationError('One or more items are no longer available.');

    const isEditableCancelledLine = (line: (typeof order.lines)[number]) =>
      order.status === 'CANCELLED' &&
      line.status === 'CANCELLED' &&
      line.returnedQuantity === 0 &&
      line.exchangedQuantity === 0 &&
      line.returnEntries.length === 0 &&
      line.exchangeLinks.length === 0 &&
      line.refunds.length === 0;
    const historyLines = order.lines.filter((line) =>
      !isEditableCancelledLine(line) && (
        !PRE_DISPATCH_LINE.includes(line.status) ||
        line.returnEntries.length > 0 ||
        line.exchangeLinks.length > 0 ||
        line.refunds.length > 0
      ),
    );
    const historyQuantityByStock = new Map<string, number>();
    for (const line of historyLines) {
      historyQuantityByStock.set(line.stockItemId, (historyQuantityByStock.get(line.stockItemId) ?? 0) + line.quantity);
    }
    const requestedByStock = new Map(input.lines.map((line) => [line.stockItemId, line]));
    for (const [stockItemId, historyQuantity] of historyQuantityByStock) {
      const requested = requestedByStock.get(stockItemId);
      if ((requested?.quantity ?? 0) < historyQuantity) {
        throw new DomainError(
          `${historyLines.find((line) => line.stockItemId === stockItemId)?.productTitle ?? 'This item'} has ${historyQuantity} unit(s) with delivery, return or exchange history and cannot be reduced below that quantity.`,
          'OUTCOME_QUANTITY_LOCKED',
        );
      }
    }

    // Preserve the line identity for every reservation delta. New lines are
    // created below before their movement is posted, so they also get a real FK.
    const reservationLinesByStock = new Map<string, (typeof order.lines)[number][]>();
    for (const line of order.lines) {
      if (!lineStatusHoldsReservation(line.status)) continue;
      const reservingLines = reservationLinesByStock.get(line.stockItemId) ?? [];
      reservingLines.push(line);
      reservationLinesByStock.set(line.stockItemId, reservingLines);
    }
    const defaultLineStatus = order.status === 'CANCELLED'
      ? 'CANCELLED'
      : order.lines.find((line) => PRE_DISPATCH_LINE.includes(line.status))?.status ?? 'PENDING';
    const retainedLineIdByStock = new Map<string, string>();
    const targetLineStatusByStock = new Map<string, OrderLineStatus>();
    const keepLineIds: string[] = [];
    for (const [index, lineInput] of input.lines.entries()) {
      const item = items.find((candidate) => candidate.id === lineInput.stockItemId)!;
      const referencePrice = item.discountPrice ?? item.sellingPrice;
      const priced = totals.lines[index];
      const existing = order.lines.find((line) =>
        line.stockItemId === lineInput.stockItemId && (PRE_DISPATCH_LINE.includes(line.status) || isEditableCancelledLine(line)),
      );
      const targetLineStatus = existing?.status ?? defaultLineStatus;
      targetLineStatusByStock.set(lineInput.stockItemId, targetLineStatus);
      const data = {
        quantity: lineInput.quantity,
        unitPrice: dec(lineInput.unitPrice),
        isPriceOverridden: !dec(lineInput.unitPrice).equals(referencePrice),
        discountType: lineInput.discountType ?? null,
        discountValue: lineInput.discountValue ? dec(lineInput.discountValue) : null,
        lineDiscount: priced.lineDiscount,
        lineTotal: priced.lineTotal,
        productTitle: item.product.title,
        variantLabel: item.variantLabel,
        sku: item.sku,
        imageUrl: item.imageUrl,
        productType: item.product.productType,
        listPrice: item.listPrice,
        attributesSnapshot: item.variant ? item.variant.attributes.map((attribute) => attribute.attributeValue.value) : [],
        productCostSnapshot: item.currentCost ?? null,
        costSnapshotAt: new Date(),
      };
      if (existing) {
        await tx.orderLine.update({ where: { id: existing.id }, data: { ...data, position: index } });
        keepLineIds.push(existing.id);
        retainedLineIdByStock.set(lineInput.stockItemId, existing.id);
      } else {
        const created = await tx.orderLine.create({
          data: {
            ...data,
            orderId: order.id,
            stockItemId: item.id,
            position: index,
            status: targetLineStatus,
          },
          select: { id: true },
        });
        keepLineIds.push(created.id);
        retainedLineIdByStock.set(lineInput.stockItemId, created.id);
      }
    }

    const releases: MovementInput[] = [];
    const reservations: MovementInput[] = [];
    const operationId = randomUUID();
    const stockIds = new Set([...reservationLinesByStock.keys(), ...requestedByStock.keys()]);
    for (const stockItemId of stockIds) {
      const priorLines = reservationLinesByStock.get(stockItemId) ?? [];
      const requested = requestedByStock.get(stockItemId);
      const targetStatus = targetLineStatusByStock.get(stockItemId);
      const targetReserved = requested && targetStatus && lineStatusHoldsReservation(targetStatus) ? requested.quantity : 0;
      const retainedLineId = retainedLineIdByStock.get(stockItemId);
      const retainedReservation = priorLines.find((line) => line.id === retainedLineId);
      const retainedBefore = retainedReservation?.quantity ?? 0;

      // A document edit consolidates active quantities onto its retained line.
      // Release every other line to that line's own FK before reserving any
      // increase, keeping the full action atomic under the caller's transaction.
      for (const line of priorLines) {
        if (line.id === retainedLineId) continue;
        releases.push({
          stockItemId,
          sourceBucket: 'BOOKED',
          destinationBucket: 'AVAILABLE',
          sourceStoreId: order.storeId,
          destinationStoreId: order.storeId,
          quantity: line.quantity,
          type: 'ORDER_STATUS',
          referenceType: 'ORDER',
          referenceId: order.id,
          referenceNumber: order.code,
          orderLineId: line.id,
          operationId,
          reason: 'Order edited: reservation moved off a retired line',
        });
      }

      const retainedDelta = targetReserved - retainedBefore;
      if (retainedDelta > 0) {
        if (!retainedLineId) throw new ConflictError('Could not find the order line for a reservation increase.');
        reservations.push({
          stockItemId,
          sourceBucket: 'AVAILABLE',
          destinationBucket: 'BOOKED',
          sourceStoreId: order.storeId,
          destinationStoreId: order.storeId,
          quantity: retainedDelta,
          type: 'ORDER_STATUS',
          referenceType: 'ORDER',
          referenceId: order.id,
          referenceNumber: order.code,
          orderLineId: retainedLineId,
          operationId,
          reason: 'Order edited: reservation increased',
        });
      } else if (retainedDelta < 0) {
        releases.push({
          stockItemId,
          sourceBucket: 'BOOKED',
          destinationBucket: 'AVAILABLE',
          sourceStoreId: order.storeId,
          destinationStoreId: order.storeId,
          quantity: -retainedDelta,
          type: 'ORDER_STATUS',
          referenceType: 'ORDER',
          referenceId: order.id,
          referenceNumber: order.code,
          orderLineId: retainedLineId!,
          operationId,
          reason: 'Order edited: reservation released',
        });
      }
    }
    if (releases.length > 0) {
      await applyMovements(tx, releases, { actorId: user.id, actorName: user.name, referenceLabel: order.code });
    }
    if (reservations.length > 0) {
      await applyMovements(tx, reservations, { actorId: user.id, actorName: user.name, referenceLabel: order.code });
    }

    for (const line of order.lines) {
      if (keepLineIds.includes(line.id)) continue;
      if (isEditableCancelledLine(line)) continue;
      if (!PRE_DISPATCH_LINE.includes(line.status) || line.returnEntries.length > 0 || line.exchangeLinks.length > 0 || line.refunds.length > 0) {
        throw new DomainError('An order line with dispatch, return, exchange or refund history cannot be removed.', 'LINE_LOCKED');
      }
      // Retain the row: posted movements are foreign-keyed to their document
      // line and neither the line nor its ledger history may be deleted.
      await tx.orderLine.update({ where: { id: line.id }, data: { status: 'CANCELLED' } });
      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          fromStatus: line.status,
          toStatus: 'CANCELLED',
          scope: 'LINE',
          orderLineId: line.id,
          quantity: line.quantity,
          reason: 'Line removed during order edit',
          actorId: user.id,
          actorName: user.name,
        },
      });
    }

    if (order.customerId) await syncCustomerAddress(tx, order.customerId, input);

    const claimed = await tx.order.updateMany({
      where: { id: order.id, version: input.expectedVersion },
      data: {
        customerName: input.customerName,
        customerPhone: normalizePhone(input.customerPhone) ?? input.customerPhone,
        customerAltPhone: input.customerAltPhone,
        deliveryAddress: input.deliveryAddress,
        deliveryDistrict: input.deliveryDistrict,
        deliveryUpazila: input.deliveryUpazila,
        deliveryNote: input.deliveryNote,
        internalNote,
        holdUntil,
        courierNote: input.courierNote ?? null,
        grossAmount: totals.grossAmount,
        lineDiscountTotal: totals.lineDiscountTotal,
        orderDiscountType: input.orderDiscountType ?? null,
        orderDiscountValue: input.orderDiscountValue ? dec(input.orderDiscountValue) : null,
        orderDiscountAmount: totals.orderDiscountAmount,
        deliveryCharge: totals.deliveryCharge,
        isPriceOverridden: input.lines.some((line) => line.discountType === 'FIXED' && dec(line.discountValue ?? 0).greaterThan(0)),
        hasIncompleteCost: input.lines.some((line) => {
          const item = items.find((candidate) => candidate.id === line.stockItemId);
          return item?.currentCost == null;
        }),
        version: { increment: 1 },
      },
    });
    if (claimed.count !== 1) throw new VersionConflictError('order');
    const statusChange = shouldTransitionToHold
      ? await changeOrderStatus(user, {
          orderId: order.id,
          status: 'ON_HOLD',
          reason: holdUntilDateKey ? `Order hold until - ${holdUntilDateKey}` : 'Order placed on hold with a requested date',
        }, tx)
      : null;
    // Pricing inputs changed: recompute the authoritative collectable amount, then
    // refresh settlement (the recorded collections themselves never move here).
    await syncOrderCollectable(tx, order.id);
    if (!statusChange) await recalculateOrderFinancials(tx, order.id);
    await recordActivity(tx, user, {
      module: 'orders',
      action: dispatchedOrLater ? 'ORDER_EDITED_AFTER_DISPATCH' : 'ORDER_UPDATED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      reason: input.reason ?? null,
      beforeData: { lines: order.lines.length, status: order.status, holdUntil: holdUntilKey(order.holdUntil) },
      afterData: { collectable: totals.customerCollectable.toString(), lines: input.lines.length, status: statusChange?.to ?? order.status, holdUntil: holdUntilDateKey, deliveryCharge: totals.deliveryCharge.toString() },
    });
    if (delivery.overridden) {
      await recordActivity(tx, user, {
        module: 'orders',
        action: 'ORDER_DELIVERY_CHARGE_OVERRIDE',
        entityType: 'Order',
        entityId: order.id,
        entityRef: order.code,
        storeId: order.storeId,
        reason: `Delivery charge overridden from ${delivery.calculated} to ${delivery.charge}`,
        beforeData: { deliveryCharge: delivery.calculated },
        afterData: { deliveryCharge: delivery.charge },
      });
    }
    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: order.id } });
  });
}

export const PRE_DISPATCH_LINE: OrderLineStatus[] = ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'PACKAGED'];

const STAFF_EDITABLE_ORDER: OrderStatus[] = ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH'];

function holdUntilKey(value: Date | null): string | null {
  return value ? businessDateKey(value) : null;
}
