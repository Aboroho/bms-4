import 'server-only';
import { randomUUID } from 'node:crypto';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { dec, money } from '@/lib/money';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';
import type { PermissionKey } from '@/lib/permissions';
import { rederiveOrderStatus as rederiveOrderStatusTx } from '@/features/orders/application/commands/order-lines';
import { recalculateOrderFinancials } from '@/features/financials/application/workflows/recalculation';
import { applyLineTransitions } from '@/features/orders/application/commands/order-lines';
import type { CreateExchangeOrderInput } from '@/features/returns/schemas/returns.schema';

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
  requireExchangePermissions(user, 'orders.create', 'exchanges.manage');
  if (input.selections.length === 0) throw new ValidationError('Select the original items being exchanged.');
  if (new Set(input.selections.map((selection) => selection.orderLineId)).size !== input.selections.length) {
    throw new ValidationError('The same original line was selected more than once.');
  }
  if (!canAccessStore(user, input.storeId)) throw new ForbiddenError('You do not have access to the selected exchange store.');

  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'exchange.create');
    const original = await tx.order.findUnique({
      where: { id: input.originalOrderId },
      select: {
        id: true,
        code: true,
        storeId: true,
        version: true,
        ecommerceOrder: { select: { siteId: true, customerAccountId: true, isTest: true } },
        lines: {
          select: { id: true, stockItemId: true, quantity: true, status: true, returnedQuantity: true, exchangedQuantity: true, productTitle: true, variantLabel: true, sku: true },
        },
      },
    });
    if (!original) throw new NotFoundError('Original order');
    if (!canAccessStore(user, original.storeId)) throw new ForbiddenError('You do not have access to the original order.');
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

    const created = await import('@/features/orders/service').then((module) => module.createOrder(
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
      await tx.exchangeLink.create({
        data: {
          originalOrderId: original.id,
          originalLineId: moved.lineId,
          exchangeOrderId: created.id,
          quantity: selection.quantity,
          status: 'PROCESSING',
          transitStoreId: input.storeId,
          actorId: user.id,
          actorName: user.name,
        },
      });
    }

    const replacementLines = await tx.orderLine.findMany({
      where: { orderId: created.id },
      select: { quantity: true, productCostSnapshot: true },
    });
    const exchangeItemCost = money(replacementLines.reduce(
      (total, line) => total.plus(dec(line.productCostSnapshot ?? 0).times(line.quantity)),
      dec(0),
    ));
    await tx.order.update({
      where: { id: created.id },
      data: {
        isExchange: true,
        originalOrderId: original.id,
        exchangeItemCost,
        exchangeItemCostSnapshotAt: new Date(),
      },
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
        exchangeItemCost: exchangeItemCost.toString(),
        selections: selectedLines.map(({ selection, line }) => ({ orderLineId: line.id, productTitle: line.productTitle, quantity: selection.quantity })),
      },
    });

    const replacement = await tx.order.findUniqueOrThrow({ where: { id: created.id }, select: { customerCollectable: true, code: true } });
    await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey, scope: 'exchange.create' }, data: { resultRef: created.id } });
    return {
      orderId: created.id,
      code: replacement.code,
      collectable: replacement.customerCollectable.toFixed(2),
      originalOrderId: original.id,
      originalOrderCode: original.code,
    };
  });
}

export function requireExchangePermissions(user: SessionUser, ...permissions: PermissionKey[]): void {
  if (user.isAdministrator) return;
  for (const permission of permissions) {
    if (!user.permissions.has(permission)) {
      throw new ForbiddenError(`You need the "${permission}" permission for this action.`);
    }
  }
}
