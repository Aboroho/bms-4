import 'server-only';
import { randomUUID } from 'node:crypto';
import type { OrderLineStatus } from '@prisma/client';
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
import { lockOrderFinancialContext, recalculateOrderFinancials, syncOrderCollectable } from '@/features/financials/server';

import type { UpdateOrderInput, UpdateOrderLinesInput } from '@/features/orders/schemas/orders.schema';
import { normalizeDeliveryLocation } from '@/features/orders/schemas/orders.schema';
import {
  EDIT_REMOVED_LINE_METADATA_KEY,
  EDIT_REMOVED_LINE_REASON,
  assertOrderNotCancelledForEdit,
  orderEditRestrictions,
} from '@/features/orders/domain/order-editability';
import { resolveOrderDeliveryCharge } from '@/features/orders/application/order-delivery';
import { changeOrderStatus } from './change-order-status';
import { holdUntilNote, resolveHoldUntil, syncCustomerAddress } from './create-order';
import { canInStore, hasStoreAccess } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';

/**
 * Everything needed to decide whether `user` may edit this order, resolved
 * against the store that OWNS the order.
 *
 * `can()` answers against the store selected in the header, which is not
 * necessarily the store the order belongs to: opening an order from another
 * permitted store then denied a user who does hold `orders.edit` where the
 * order actually lives, and — the dangerous direction — could have allowed one
 * whose grant is only in the header's store. Every check here therefore goes
 * through `canInStore(user, order.storeId, …)`.
 */
async function loadOrderEditContext(orderId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      storeId: true,
      status: true,
      isExchange: true,
      courierStatus: true,
      settlementStatus: true,
      dispatchedAt: true,
      consignment: { select: { id: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  const restrictions = orderEditRestrictions({
    status: order.status,
    courierStatus: order.courierStatus,
    hasConsignment: Boolean(order.consignment),
    settlementStatus: order.settlementStatus,
    dispatchedAt: order.dispatchedAt,
    isExchange: order.isExchange,
  });
  return { order, restrictions };
}

/** The permissions this caller holds in the order's OWN store. */
function editPermissionsInOrderStore(user: SessionUser, storeId: string) {
  return {
    canEdit: canInStore(user, storeId, 'orders.edit'),
    canEditAfterDispatch: canInStore(user, storeId, 'orders.edit_after_dispatch'),
  };
}

export async function assertOrderEditable(user: SessionUser, orderId: string): Promise<void> {
  const { order, restrictions } = await loadOrderEditContext(orderId);
  if (!hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
  // A cancelled order (normal or exchange) is never editable — not by the
  // after-dispatch permission, not by a super administrator. Checked here so
  // every edit entry point (full edit, line edit, note update) refuses it
  // before any permission tier is consulted.
  assertOrderNotCancelledForEdit(restrictions);
  const permissions = editPermissionsInOrderStore(user, order.storeId);
  if (!permissions.canEdit) {
    throw new ForbiddenError('You need the "orders.edit" permission in the store that owns this order.');
  }
  if (!restrictions.afterDispatchRestricted || permissions.canEditAfterDispatch) return;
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
 *
 * `options.linesOnly` is the line-item edit path: the customer, delivery and
 * note columns are left exactly as they are persisted, and the customer's saved
 * address is not re-synchronised. Everything else — reservation deltas, line
 * history locks, pricing, the optimistic version check, idempotency and the
 * activity record — is the same code as a full edit, so the two can never drift.
 */
export async function updateOrder(
  user: SessionUser,
  rawInput: UpdateOrderInput,
  options: { linesOnly?: boolean } = {},
): Promise<void> {
  const linesOnly = options.linesOnly === true;
  const input = normalizeDeliveryLocation(rawInput);
  await withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, `order.update.${input.orderId}`);
    // Canonical financial lock order before any line/stock lock is taken, so
    // the settlement refresh at the end cannot deadlock against a resync.
    if (!(await lockOrderFinancialContext(tx, input.orderId))) throw new NotFoundError('Order');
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
        dispatchedAt: true,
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
            returnedQuantity: true, exchangedQuantity: true, metadata: true,
            returnEntries: { select: { id: true, quantity: true, status: true } },
            exchangeLinks: { select: { id: true, quantity: true, status: true } },
          },
        },
        consignment: { select: { id: true } },
        // Line-scoped history rows only: the edit-removal marker lookup.
        statusHistory: {
          where: { scope: 'LINE', reason: EDIT_REMOVED_LINE_REASON },
          select: { orderLineId: true },
        },
      },
    });
    if (!order) throw new NotFoundError('Order');
    if (!hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');

    /*
     * A cancelled order is never editable, by anyone, through any edit path.
     * Asserted inside the transaction (not only in the action) so a direct
     * command call cannot bypass it, and before the permission tiers so
     * neither `orders.edit_after_dispatch` nor super-admin status can
     * override cancellation. Restoring a cancelled order remains a
     * lifecycle transition, not an edit.
     */
    const restrictions = orderEditRestrictions({
      status: order.status,
      courierStatus: order.courierStatus,
      hasConsignment: Boolean(order.consignment),
      settlementStatus: order.settlementStatus,
      dispatchedAt: order.dispatchedAt,
      isExchange: order.isExchange,
    });
    assertOrderNotCancelledForEdit(restrictions);

    /*
     * Authoritative authorization, in the store that owns the order. `can()`
     * would answer against whichever store the header happens to point at,
     * which is how an order opened from another permitted store could be
     * refused — or, worse, allowed — for the wrong reason.
     */
    const permissions = editPermissionsInOrderStore(user, order.storeId);
    if (!permissions.canEdit) {
      throw new ForbiddenError('You need the "orders.edit" permission in the store that owns this order.');
    }
    const canEditAfterDispatch = permissions.canEditAfterDispatch;
    if (order.version !== input.expectedVersion) throw new VersionConflictError('order');

    const dispatchedOrLater = restrictions.statusRestricted || Boolean(order.dispatchedAt);
    const courierBooked = restrictions.courierBooked;
    if ((dispatchedOrLater || courierBooked) && !canEditAfterDispatch) {
      throw new DomainError('This order has already been booked or dispatched. Editing requires the "orders.edit_after_dispatch" permission.', 'EDIT_AFTER_DISPATCH');
    }
    if (restrictions.settled && !canEditAfterDispatch) {
      throw new DomainError('Settled orders cannot be edited.', 'SETTLED_LOCKED');
    }
    if (restrictions.requiresReason && (input.reason?.trim().length ?? 0) < 5) {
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
    const locationChanged = !linesOnly && order.deliveryDistrict !== input.deliveryDistrict;
    const submittedMatchesStored = linesOnly || (input.deliveryCharge != null && dec(input.deliveryCharge).equals(order.deliveryCharge));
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

    /*
     * Line-level outcome classification. Whether a line may still be edited
     * is decided by what physically happened to ITS units — never by the
     * order's overall status:
     *
     * - `physicalOutcomeQuantity` counts units that were delivered, are in
     *   flight, are in return/exchange processing, or were returned or
     *   exchanged. These are split rows (one status per quantity), so for
     *   outcome statuses the row quantity IS the outcome quantity; the
     *   cumulative counters and entry quantities cover lines whose outcome
     *   is recorded alongside an active remainder. A refund record alone
     *   contributes nothing: money moving is not proof that any unit
     *   physically moved.
     * - A line cancelled by an earlier edit (the `scope = 'LINE'` history
     *   marker above, or the `removedViaEdit` metadata flag) with no
     *   physical outcome is inactive history: it must not block later edits,
     *   and re-adding the same item creates a fresh active line while the
     *   removed row, its movements and its history stay untouched.
     */
    const editRemovedLineIds = new Set(
      order.statusHistory
        .map((row) => row.orderLineId)
        .filter((id): id is string => Boolean(id)),
    );
    const FULL_OUTCOME_LINE_STATUSES: ReadonlySet<OrderLineStatus> = new Set([
      'DELIVERED', 'DISPATCHED', 'RETURN_PROCESSING', 'RETURNED',
      'DAMAGED', 'LOST', 'EXCHANGE_PROCESSING', 'EXCHANGED',
    ]);
    const physicalOutcomeQuantity = (line: (typeof order.lines)[number]): number => {
      let outcome = FULL_OUTCOME_LINE_STATUSES.has(line.status) ? line.quantity : 0;
      outcome = Math.max(outcome, line.returnedQuantity, line.exchangedQuantity);
      const returned = line.returnEntries
        .filter((entry) => entry.status !== 'CANCELLED')
        .reduce((sum, entry) => sum + entry.quantity, 0);
      const exchanged = line.exchangeLinks
        .filter((link) => link.status !== 'CANCELLED')
        .reduce((sum, link) => sum + link.quantity, 0);
      return Math.max(outcome, returned, exchanged);
    };
    const metadataRecord = (value: unknown): Record<string, unknown> =>
      typeof value === 'object' && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
    const isEditRemovedLine = (line: (typeof order.lines)[number]) =>
      editRemovedLineIds.has(line.id) ||
      metadataRecord(line.metadata)[EDIT_REMOVED_LINE_METADATA_KEY] === true;
    const isInactiveCancelledLine = (line: (typeof order.lines)[number]) =>
      line.status === 'CANCELLED' && physicalOutcomeQuantity(line) === 0;
    /*
     * Only units with a genuine physical outcome lock the quantity, and only
     * to that many units. An edit-removed line has no physical outcome, so
     * it contributes nothing here; if a marker ever coexisted with a real
     * outcome the outcome still wins and the quantity stays protected.
     */
    const historyLines = order.lines.filter((line) => physicalOutcomeQuantity(line) > 0);
    const historyQuantityByStock = new Map<string, number>();
    for (const line of historyLines) {
      const outcome = physicalOutcomeQuantity(line);
      historyQuantityByStock.set(line.stockItemId, (historyQuantityByStock.get(line.stockItemId) ?? 0) + outcome);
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
      /*
       * Retain an active pre-dispatch line for this item when there is one.
       * On a cancelled order an inactive cancelled line is retained as-is
       * (the order stays cancelled) — but a line removed by an earlier edit
       * is never retained or rewritten: re-adding the item creates a fresh
       * line (active on a live order, cancelled on a cancelled one) and the
       * removed row and its history stay untouched.
       */
      const existing = order.lines.find((line) =>
        line.stockItemId === lineInput.stockItemId &&
        (PRE_DISPATCH_LINE.includes(line.status) ||
          (order.status === 'CANCELLED' && isInactiveCancelledLine(line) && !isEditRemovedLine(line))),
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
      /*
       * Already inactive — removed by an earlier edit, or cancelled with the
       * order. There is nothing left to remove, and the row must not block
       * this edit: it stays exactly as it is, history and all. (An
       * edit-removed line always lands here; the marker is what tells the
       * UI why it is cancelled.)
       */
      if (isInactiveCancelledLine(line)) continue;
      if (physicalOutcomeQuantity(line) > 0 || !PRE_DISPATCH_LINE.includes(line.status)) {
        throw new DomainError('An order line with dispatch, delivery, return or exchange history cannot be removed.', 'LINE_LOCKED');
      }
      // Retain the row: posted movements are foreign-keyed to their document
      // line and neither the line nor its ledger history may be deleted. The
      // history row plus the metadata flag are the machine-readable record
      // that this line was removed by an edit (see the classification above).
      await tx.orderLine.update({
        where: { id: line.id },
        data: {
          status: 'CANCELLED',
          metadata: {
            ...metadataRecord(line.metadata),
            [EDIT_REMOVED_LINE_METADATA_KEY]: true,
          },
        },
      });
      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          fromStatus: line.status,
          toStatus: 'CANCELLED',
          scope: 'LINE',
          orderLineId: line.id,
          quantity: line.quantity,
          reason: EDIT_REMOVED_LINE_REASON,
          actorId: user.id,
          actorName: user.name,
        },
      });
    }

    // A line-only edit never rewrites the customer's saved address: it is not
    // what is being edited, and canonicalising it here would be a silent change.
    if (order.customerId && !linesOnly) await syncCustomerAddress(tx, order.customerId, input);

    const claimed = await tx.order.updateMany({
      where: { id: order.id, version: input.expectedVersion },
      data: {
        /*
         * Everything not being edited keeps its persisted value. A line-only
         * edit does not carry these fields at all, so they are never written.
         */
        ...(linesOnly
          ? {}
          : {
              customerName: input.customerName,
              customerPhone: normalizePhone(input.customerPhone) ?? input.customerPhone,
              customerAltPhone: input.customerAltPhone,
              deliveryAddress: input.deliveryAddress,
              deliveryDistrict: input.deliveryDistrict,
              deliveryUpazila: input.deliveryUpazila,
              deliveryNote: input.deliveryNote,
              internalNote,
              courierNote: input.courierNote ?? null,
            }),
        holdUntil,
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

/**
 * Line-item edit: add, remove or change quantities and line discounts, and
 * nothing else.
 *
 * The persisted customer, delivery and note values are read here and handed
 * straight back, and `updateOrder` is told not to write them at all, so a
 * line-only edit can neither fail on a hidden field (an in-store order has no
 * delivery address or district) nor blank one. Every other rule — reservation
 * deltas, line history locks, pricing, the optimistic version check,
 * idempotency and the activity record — is the same code path as a full edit.
 */
export async function updateOrderLines(user: SessionUser, input: UpdateOrderLinesInput): Promise<void> {
  await assertOrderEditable(user, input.orderId);
  const order = await prisma.order.findUnique({
    where: { id: input.orderId },
    select: {
      customerName: true,
      customerPhone: true,
      customerAltPhone: true,
      deliveryAddress: true,
      deliveryDistrict: true,
      deliveryUpazila: true,
      deliveryNote: true,
      internalNote: true,
      courierNote: true,
      holdUntil: true,
    },
  });
  if (!order) throw new NotFoundError('Order');
  await updateOrder(
    user,
    {
      orderId: input.orderId,
      expectedVersion: input.expectedVersion,
      // Carried so the shared pricing and hold logic has a complete input, but
      // never written back: `linesOnly` skips every one of these columns.
      customerName: order.customerName ?? '',
      customerPhone: order.customerPhone ?? '',
      customerAltPhone: order.customerAltPhone ?? '',
      deliveryAddress: order.deliveryAddress ?? '',
      deliveryDistrict: order.deliveryDistrict ?? '',
      deliveryUpazila: order.deliveryUpazila,
      deliveryNote: order.deliveryNote,
      internalNote: order.internalNote,
      courierNote: order.courierNote,
      holdUntil: null,
      lines: input.lines,
      deliveryCharge: input.deliveryCharge,
      deliveryChargeOverride: input.deliveryChargeOverride,
      orderDiscountType: input.orderDiscountType,
      orderDiscountValue: input.orderDiscountValue,
      reason: input.reason,
      idempotencyKey: input.idempotencyKey,
    },
    { linesOnly: true },
  );
}

export const PRE_DISPATCH_LINE: OrderLineStatus[] = ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'PACKAGED'];

function holdUntilKey(value: Date | null): string | null {
  return value ? businessDateKey(value) : null;
}
