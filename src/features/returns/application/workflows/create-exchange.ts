import 'server-only';
import { randomUUID } from 'node:crypto';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { dec, money } from '@/lib/money';

import type { PermissionKey } from '@/lib/permissions';
import { rederiveOrderStatus as rederiveOrderStatusTx } from '@/features/orders/server';
import { lockOrderFinancialContext, recalculateOrderFinancials } from '@/features/financials/server';
import { applyLineTransitions } from '@/features/orders/server';
import type { CreateExchangeOrderInput } from '@/features/returns/schemas/returns.schema';
import { canInStore, hasStoreAccess, requireResourceStorePermission } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';

/**
 * Creates the replacement order and starts exchange processing on the original
 * quantities in one transaction (§9.2).
 *
 * Original units move Delivered → Exchange processing, which posts
 * Complete → Incoming transit. Cancelling the replacement before receipt moves
 * them back and reverses the movement.
 */
export async function createExchangeOrder(
  user: SessionUser,
  input: CreateExchangeOrderInput,
): Promise<{ orderId: string; code: string; collectable: string; originalOrderId: string; originalOrderCode: string }> {
  if (input.selections.length === 0) throw new ValidationError('Select the original items being exchanged.');
  if (new Set(input.selections.map((selection) => selection.orderLineId)).size !== input.selections.length) {
    throw new ValidationError('The same original line was selected more than once.');
  }
  if (!hasStoreAccess(user, input.storeId)) throw new ForbiddenError('You do not have access to the selected exchange store.');

  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'exchange.create');
    // Lock the original order's financial context first (canonical order);
    // the replacement created below is new and unassigned.
    if (!(await lockOrderFinancialContext(tx, input.originalOrderId))) throw new NotFoundError('Original order');
    const original = await tx.order.findUnique({
      where: { id: input.originalOrderId },
      select: {
        id: true,
        code: true,
        storeId: true,
        version: true,
        ecommerceOrder: { select: { siteId: true, customerAccountId: true, isTest: true } },
        lines: {
          select: { id: true, stockItemId: true, quantity: true, status: true, returnedQuantity: true, exchangedQuantity: true, productTitle: true, variantLabel: true, sku: true, productCostSnapshot: true },
        },
      },
    });
    if (!original) throw new NotFoundError('Original order');
    if (!hasStoreAccess(user, original.storeId)) throw new ForbiddenError('You do not have access to the original order.');
    /*
     * Authoritative exchange authorization, checked against the stores this
     * exchange actually touches: the original order's own store and the store
     * that will own the replacement order. The globally selected store never
     * decides this — an exchange may legitimately be created from a different
     * store than the one the header happens to show.
     */
    requireResourceStorePermission(user, original.storeId, 'exchanges.view', 'exchanges.create');
    requireResourceStorePermission(user, input.storeId, 'orders.create');
    const selectedLines: Array<{ selection: CreateExchangeOrderInput['selections'][number]; line: (typeof original.lines)[number] }> = [];
    for (const selection of input.selections) {
      const line = original.lines.find((candidate) => candidate.id === selection.orderLineId);
      if (!line) throw new ValidationError('That line is not part of the original order.');
      // Order status is a summary and can be mixed (for example, one quantity
      // is still returning while another is Delivered). Exchange eligibility is
      // therefore checked on each selected quantity, not the header status.
      if (line.status !== 'DELIVERED') {
        throw new DomainError(`${line.productTitle} is not currently Delivered.`, 'ORDER_NOT_DELIVERED');
      }
      const available = line.quantity - line.returnedQuantity - line.exchangedQuantity;
      if (selection.quantity > available) {
        throw new DomainError(`${line.productTitle}: only ${Math.max(available, 0)} unit(s) can still be exchanged.`, 'EXCHANGE_EXCEEDS_QUANTITY');
      }
      selectedLines.push({ selection, line });
    }

    const claimed = await tx.order.updateMany({ where: { id: original.id, version: original.version }, data: { version: { increment: 1 } } });
    if (claimed.count !== 1) throw new VersionConflictError('original order');

    const created = await import('@/features/orders/server').then((module) => module.createOrder(
      user,
      {
        storeId: input.storeId,
        channel: input.channel,
        orderDate: input.orderDate ?? '',
        holdUntil: input.holdUntil ?? null,
        customerId: input.customerId,
        customerName: input.customerName,
        customerPhone: input.customerPhone,
        customerAltPhone: input.customerAltPhone,
        saveCustomer: input.saveCustomer,
        internalNote: input.internalNote ?? `Exchange for ${original.code}`,
        courierNote: input.courierNote,
        deliveryAddress: input.deliveryAddress,
        deliveryDistrict: input.deliveryDistrict,
        deliveryUpazila: input.deliveryUpazila,
        deliveryNote: input.deliveryNote,
        lines: input.lines,
        deliveryCharge: input.deliveryCharge,
        orderDiscountType: input.orderDiscountType ?? null,
        orderDiscountValue: input.orderDiscountValue ?? null,
        amountPaid: input.amountPaid ?? null,
        idempotencyKey: `exchange-order-${randomUUID()}`,
      },
      tx,
      original.ecommerceOrder
        ? {
            siteId: original.ecommerceOrder.siteId,
            customerAccountId: original.ecommerceOrder.customerAccountId,
            isTest: original.ecommerceOrder.isTest,
          }
        : undefined,
    ));

    // Original quantities: Delivered → Exchange processing (Complete → Incoming).
    for (const { selection, line } of selectedLines) {
      const transitions = await applyLineTransitions(
        tx,
        { userId: user.id, userName: user.name },
        {
          orderId: original.id,
          orderCode: original.code,
          orderStoreId: original.storeId,
          reason: `Linked to exchange order ${created.code}`,
          transitions: [{
            line,
            request: {
              lineId: line.id,
              quantity: selection.quantity,
              targetStatus: 'EXCHANGE_PROCESSING',
              transitStoreId: input.storeId,
              reason: `Exchange order ${created.code}`,
            },
            exchangeStoreId: input.storeId,
          }],
        },
      );
      const moved = transitions[0];
      if (!moved) throw new ConflictError('Could not start exchange processing for the selected quantity.');
      if (selection.quantity < line.quantity) {
        // applyLineTransitions already split the row for a partial quantity.
      }
      /*
       * Capture the ORIGINAL item's historical cost now. The exchange P/L credits
       * this amount back (the customer returned goods the shop had already paid
       * for), and it must never be recomputed from live costs or from the
       * replacement lines. A missing snapshot stays NULL so the exchange shows as
       * unresolved instead of being costed at zero.
       */
      const unitCostSnapshot = line.productCostSnapshot ?? null;
      await tx.exchangeLink.create({
        data: {
          originalOrderId: original.id,
          originalLineId: moved.lineId,
          exchangeOrderId: created.id,
          quantity: selection.quantity,
          status: 'PROCESSING',
          transitStoreId: input.storeId,
          originalUnitCostSnapshot: unitCostSnapshot,
          originalCostSnapshot: unitCostSnapshot === null ? null : money(dec(unitCostSnapshot).times(selection.quantity)),
          costSnapshotAt: new Date(),
          actorId: user.id,
          actorName: user.name,
        },
      });
    }

    const originalExchangedCost = money(selectedLines.reduce((total, { selection, line }) => (
      line.productCostSnapshot === null
        ? total
        : total.plus(dec(line.productCostSnapshot).times(selection.quantity))
    ), dec(0)));
    await tx.order.update({
      where: { id: created.id },
      data: { isExchange: true, originalOrderId: original.id },
    });
    await recalculateOrderFinancials(tx, created.id);
    await rederiveOrderStatusTx(tx, original.id, { user, reason: `Exchange order ${created.code} created` });
    const detail = selectedLines
      .map(({ selection, line }) => `${line.productTitle}${line.variantLabel ? ` · ${line.variantLabel}` : ''} ×${selection.quantity}`)
      .join(', ');
    await tx.orderDeliveryLog.create({
      data: { orderId: original.id, event: 'EXCHANGE_ORDER_CREATED', detail: `${created.code} · ${detail}`, actorId: user.id, actorName: user.name },
    });
    await tx.orderDeliveryLog.create({
      data: { orderId: created.id, event: 'EXCHANGE_LINKED_TO_ORIGINAL', detail: original.code, actorId: user.id, actorName: user.name },
    });
    await recordActivity(tx, user, {
      module: 'exchanges',
      action: 'EXCHANGE_ORDER_CREATED',
      entityType: 'Order',
      entityId: created.id,
      entityRef: created.code,
      storeId: original.storeId,
      reason: `Exchange for ${original.code}`,
      afterData: {
        originalOrderId: original.id,
        originalOrderCode: original.code,
        replacementStoreId: input.storeId,
        originalExchangedCost: originalExchangedCost.toString(),
        selections: selectedLines.map(({ selection, line }) => ({ orderLineId: line.id, productTitle: line.productTitle, quantity: selection.quantity })),
      },
    });

    const replacement = await tx.order.findUniqueOrThrow({
      where: { id: created.id },
      select: { code: true, collectable: { select: { amount: true } } },
    });
    await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey, scope: 'exchange.create' }, data: { resultRef: created.id } });
    return {
      orderId: created.id,
      code: replacement.code,
      collectable: (replacement.collectable?.amount ?? dec(0)).toFixed(2),
      originalOrderId: original.id,
      originalOrderCode: original.code,
    };
  });
}

/**
 * Exchange permissions are always checked against the store that owns the
 * record being touched — never against the globally selected store. Kept as a
 * named helper so every exchange command states the same rule the same way.
 */
export function requireExchangePermissionsIn(user: SessionUser, storeIds: readonly string[], ...permissions: PermissionKey[]): void {
  const unique = [...new Set(storeIds.filter(Boolean))];
  if (unique.length === 0) throw new ForbiddenError('A store is required for this operation.');
  for (const storeId of unique) requireResourceStorePermission(user, storeId, ...permissions);
}

/** True when the user may read exchange history and relationships in that store. */
export function canViewExchangesIn(user: SessionUser, storeId: string): boolean {
  return canInStore(user, storeId, 'exchanges.view');
}
