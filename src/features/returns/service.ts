import 'server-only';

import { randomUUID } from 'node:crypto';

import type { OrderLineStatus, OrderStatus, Prisma, ReturnReasonKind } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { nextDocumentNumber } from '@/lib/documents';
import { dec, money } from '@/lib/money';
import { reverseMovements } from '@/features/inventory/application/movement.service';
import { parseBusinessDate } from '@/lib/dates';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';
import type { PermissionKey } from '@/lib/permissions';
import { assertOrderNotCancelledExchange, recordLineStatusChangesTx, recalculateOrderTotals, type LineStatusChange } from '@/features/orders/service';
import { rederiveOrderStatus as rederiveOrderStatusTx } from '@/features/orders/application/commands/order-lines';
import { lockCourierPaymentRow, lockInStorePaymentRow, lockOrderRow, recalculateOrderFinancials } from '@/features/financials/application/workflows/recalculation';
import { applyLineTransitions } from '@/features/orders/application/commands/order-lines';
import { canTransitionLine, LINE_STATUS_LABELS } from '@/features/orders/domain/status';
import { POST_DISPATCH_ORDER_STATUSES } from '@/features/orders/domain/policies/order-status.policy';
import type {
  CreateExchangeOrderInput,
  CreateReturnInput,
  ReceiveExchangeGoodsInput,
  RecordRefundInput,
} from '@/features/returns/schemas/returns.schema';

/**
 * Returns, exchanges and refunds (policy §9).
 *
 * There is no return-request document workflow. The Return & Delivery tab moves
 * quantities from one line status to another and the shared line service posts
 * the matching movement. A ReturnEntry only exists as the audit trail of that
 * decision, so the same quantity can never be "expected" twice.
 *
 * A refund remains a separate money document against collected cash; it never
 * moves stock.
 */

const RETURN_HOME_STATUSES: OrderStatus[] = POST_DISPATCH_ORDER_STATUSES;
const REFUNDABLE_ORDER_STATUSES: OrderStatus[] = POST_DISPATCH_ORDER_STATUSES;

function requireExchangePermissions(user: SessionUser, ...permissions: PermissionKey[]): void {
  if (user.isAdministrator) return;
  for (const permission of permissions) {
    if (!user.permissions.has(permission)) {
      throw new ForbiddenError(`You need the "${permission}" permission for this action.`);
    }
  }
}

/** A refund and its order P/L must not land after an associated payment is finalized. */
async function assertNoAccountedPaymentForRefund(tx: Tx, orderId: string): Promise<void> {
  const association = await tx.orderPaymentAssociation.findFirst({
    where: { orderId, isActive: true },
    select: { courierPaymentId: true, inStorePaymentId: true },
  });
  if (!association) return;
  const status = association.courierPaymentId
    ? await lockCourierPaymentRow(tx, association.courierPaymentId)
    : association.inStorePaymentId
      ? await lockInStorePaymentRow(tx, association.inStorePaymentId)
      : null;
  if (status === 'ACCOUNTED') {
    throw new DomainError('A refund cannot be recorded for an order linked to an Accounted payment. Reverse the accounting batch first.', 'ACCOUNTED_PAYMENT_REFUND_BLOCKED');
  }
}

type ReturnAwareLineChangesInput = {
  orderId: string;
  expectedVersion?: number;
  idempotencyKey?: string | null;
  storeId?: string | null;
  reason: string;
  reasonKind?: ReturnReasonKind;
  note?: string | null;
  changes: LineStatusChange[];
};

type ReturnAwareLineChangesResult = {
  orderId: string;
  orderStatus: OrderStatus;
  lines: Array<{ lineId: string; from: OrderLineStatus; to: OrderLineStatus; quantity: number }>;
};

type ReturnEntrySummary = { id: string; code: string; orderLineId: string; quantity: number };

/**
 * Persist return entries in the same transaction as their line transition.
 * Return stock is always associated with the store that owns the initiating order.
 */
async function recordReturnAwareLineChangesTx(
  tx: Tx,
  user: SessionUser,
  input: ReturnAwareLineChangesInput,
): Promise<{ result: ReturnAwareLineChangesResult; createdReturns: ReturnEntrySummary[] }> {
  if (new Set(input.changes.map((change) => change.lineId)).size !== input.changes.length) {
    throw new ValidationError('The same order line appears more than once.');
  }
  const order = await tx.order.findUnique({
    where: { id: input.orderId },
    select: { id: true, storeId: true, lines: { select: { id: true, status: true } } },
  });
  if (!order) throw new NotFoundError('Order');
  if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to this order.');
  if (input.storeId && input.storeId !== order.storeId) {
    throw new ForbiddenError('Returns must remain at the initiating order\'s store.');
  }

  const linesById = new Map(order.lines.map((line) => [line.id, line]));
  const changes = input.changes.map((change) => {
    const line = linesById.get(change.lineId);
    if (!line) throw new ValidationError('One of the selected lines no longer belongs to this order.');
    const storeBound =
      change.targetStatus === 'RETURN_PROCESSING' ||
      change.targetStatus === 'RETURNED' ||
      change.targetStatus === 'DAMAGED' ||
      change.targetStatus === 'LOST' ||
      (change.targetStatus === 'DELIVERED' && line.status === 'RETURN_PROCESSING');
    if (storeBound && change.transitStoreId && change.transitStoreId !== order.storeId) {
      throw new ForbiddenError('Returns must remain at the initiating order\'s store.');
    }
    return {
      ...change,
      transitStoreId: storeBound ? order.storeId : change.transitStoreId ?? order.storeId,
    };
  });

  const result = await recordLineStatusChangesTx(tx, user, {
    orderId: order.id,
    expectedVersion: input.expectedVersion,
    idempotencyKey: input.idempotencyKey,
    reason: input.reason,
    changes,
  });
  const createdReturns: ReturnEntrySummary[] = [];
  const reasonKind = input.reasonKind ?? 'OTHER';

  for (const [index, change] of changes.entries()) {
    const transitioned = result.lines[index];
    if (!transitioned || transitioned.quantity !== change.quantity || transitioned.to !== change.targetStatus) {
      throw new ConflictError('The requested return quantity did not transition as requested.');
    }

    if (change.targetStatus === 'RETURN_PROCESSING') {
      const code = await nextDocumentNumber(tx, 'RETURN');
      const entry = await tx.returnEntry.create({
        data: {
          code,
          orderId: order.id,
          orderLineId: transitioned.lineId,
          quantity: transitioned.quantity,
          reasonKind,
          note: input.note ?? (reasonKind === 'OTHER' ? (change.reason ?? input.reason).slice(0, 500) : null),
          status: 'RETURN_PROCESSING',
          transitStoreId: order.storeId,
          actorId: user.id,
          actorName: user.name,
        },
        select: { id: true, code: true, orderLineId: true, quantity: true },
      });
      createdReturns.push(entry);
      continue;
    }

    const isDirectCourierReturn = change.targetStatus === 'RETURNED' && transitioned.from === 'DISPATCHED';
    if (isDirectCourierReturn) {
      if (change.physicallyReceivedAndInspected !== true) {
        throw new DomainError(
          'Confirm that the courier return has been physically received and inspected before marking it Returned.',
          'RETURN_NOT_RECEIVED_OR_INSPECTED',
        );
      }
      const code = await nextDocumentNumber(tx, 'RETURN');
      const entry = await tx.returnEntry.create({
        data: {
          code,
          orderId: order.id,
          orderLineId: transitioned.lineId,
          quantity: transitioned.quantity,
          reasonKind: 'COURIER_RETURN',
          note: input.note ?? (change.reason ?? input.reason).slice(0, 500),
          status: 'RETURNED',
          transitStoreId: order.storeId,
          actorId: user.id,
          actorName: user.name,
          metadata: { directFromDispatch: true, physicallyReceivedAndInspected: true },
        },
        select: { id: true, code: true, orderLineId: true, quantity: true },
      });
      createdReturns.push(entry);
      continue;
    }

    const isReturnReceipt = ['RETURNED', 'DAMAGED', 'LOST'].includes(change.targetStatus);
    const isReturnCancellation = change.targetStatus === 'DELIVERED' && transitioned.from === 'RETURN_PROCESSING';
    if (!isReturnReceipt && !isReturnCancellation) continue;
    if (transitioned.from !== 'RETURN_PROCESSING') {
      throw new DomainError('Only quantities already in return processing can be received or cancelled.', 'RETURN_OUTCOME_MISMATCH');
    }

    const entries = await tx.returnEntry.findMany({
      where: { orderId: order.id, orderLineId: change.lineId, status: 'RETURN_PROCESSING' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, quantity: true, reasonKind: true, note: true },
    });
    const openQuantity = entries.reduce((total, entry) => total + entry.quantity, 0);
    if (openQuantity < change.quantity) {
      throw new DomainError(
        `Only ${openQuantity} unit(s) have an open return record for this line.`,
        'RETURN_ENTRY_QUANTITY_MISMATCH',
      );
    }

    let remaining = change.quantity;
    const entryStatus = isReturnCancellation ? 'CANCELLED' : change.targetStatus;
    for (const entry of entries) {
      if (remaining <= 0) break;
      const processed = Math.min(entry.quantity, remaining);
      if (processed === entry.quantity) {
        await tx.returnEntry.update({
          where: { id: entry.id },
          data: { status: entryStatus, orderLineId: transitioned.lineId, transitStoreId: order.storeId },
        });
      } else {
        await tx.returnEntry.update({ where: { id: entry.id }, data: { quantity: entry.quantity - processed } });
        const code = await nextDocumentNumber(tx, 'RETURN');
        await tx.returnEntry.create({
          data: {
            code,
            orderId: order.id,
            orderLineId: transitioned.lineId,
            quantity: processed,
            reasonKind: entry.reasonKind,
            note: entry.note,
            status: entryStatus,
            transitStoreId: order.storeId,
            actorId: user.id,
            actorName: user.name,
            metadata: { splitFromReturnEntryId: entry.id },
          },
        });
      }
      remaining -= processed;
    }
    if (remaining !== 0) throw new ConflictError('The return entry allocation changed while it was being received.');
  }

  if (changes.some((change) => change.targetStatus === 'RETURN_PROCESSING' || ['RETURNED', 'DAMAGED', 'LOST'].includes(change.targetStatus))) {
    await recordActivity(tx, user, {
      module: 'returns',
      action: changes.some((change) => change.targetStatus === 'RETURN_PROCESSING') ? 'RETURN_QUANTITY_CHANGED' : 'RETURN_OUTCOME_RECORDED',
      entityType: 'Order',
      entityId: order.id,
      storeId: order.storeId,
      reason: input.reason,
      afterData: { changes: result.lines.map((line) => ({ lineId: line.lineId, quantity: line.quantity, from: line.from, to: line.to })) },
    });
  }

  return { result, createdReturns };
}

/** Route external order-line changes through the return audit and store rules. */
export async function recordReturnAwareLineChanges(
  user: SessionUser,
  input: ReturnAwareLineChangesInput,
): Promise<ReturnAwareLineChangesResult> {
  return withTransaction(async (tx) => {
    const { result } = await recordReturnAwareLineChangesTx(tx, user, input);
    return result;
  });
}

/**
 * Compatibility entry point used by API clients and the integration tests: it
 * records the audit entries for a return decision. Quantity changes remain the
 * responsibility of `recordLineStatusChanges`, which is the only writer.
 */
export async function createReturn(
  user: SessionUser,
  input: CreateReturnInput,
): Promise<{ id: string; code: string; returnCode: string; entryIds: string[]; returnCodes: string[] }> {
  if (input.lines.length === 0) throw new ValidationError('Pick at least one line to return.');
  if (new Set(input.lines.map((line) => line.orderLineId)).size !== input.lines.length) {
    throw new ValidationError('The same order line appears more than once.');
  }
  return withTransaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: {
        id: true,
        code: true,
        storeId: true,
        status: true,
        lines: { select: { id: true, quantity: true, status: true, returnedQuantity: true, exchangedQuantity: true, productTitle: true } },
      },
    });
    if (!order) throw new NotFoundError('Order');
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to this order.');
    if (!RETURN_HOME_STATUSES.includes(order.status)) {
      throw new DomainError('A return can only start once the order has been dispatched.', 'ORDER_NOT_DISPATCHABLE');
    }

    for (const line of input.lines) {
      const target = order.lines.find((candidate) => candidate.id === line.orderLineId);
      if (!target) throw new ValidationError('One of those lines is not part of this order.');
      const available = target.quantity - target.returnedQuantity - target.exchangedQuantity;
      if (line.quantity > available) {
        throw new DomainError(`${target.productTitle}: only ${Math.max(0, available)} unit(s) can still be returned.`, 'RETURN_EXCEEDS_QUANTITY');
      }
      if (!canTransitionLine(target.status, 'RETURN_PROCESSING')) {
        throw new DomainError(`${target.productTitle} is ${LINE_STATUS_LABELS[target.status].toLowerCase()} and cannot enter return processing.`, 'INVALID_LINE_TRANSITION');
      }
    }

    const { result, createdReturns } = await recordReturnAwareLineChangesTx(tx, user, {
      orderId: order.id,
      idempotencyKey: input.idempotencyKey,
      reason: input.note ?? `Return started (${input.reasonKind.replaceAll('_', ' ').toLowerCase()})`,
      reasonKind: input.reasonKind,
      note: input.note,
      changes: input.lines.map((line) => ({
        lineId: line.orderLineId,
        quantity: line.quantity,
        targetStatus: 'RETURN_PROCESSING',
        transitStoreId: order.storeId,
      })),
    });
    const entryIds = createdReturns.map((entry) => entry.id);
    const returnCodes = createdReturns.map((entry) => entry.code);
    if (createdReturns.length !== input.lines.length) throw new ConflictError('The return entries did not match the requested lines.');
    return { id: result.orderId, code: order.code, returnCode: returnCodes[0] ?? '', entryIds, returnCodes };
  });
}

/**
 * Moves quantities from the return / exchange transit bucket to an outcome.
 * The stock decisions are exactly the policy's:
 *
 *   Return processing → Returned : Incoming transit → Available
 *   Return processing → Damaged  : Incoming transit → Damaged
 *   Return processing → Lost     : Incoming transit → Lost
 *   Exchange processing → Exchanged : Incoming transit → Available
 */
export async function markReturned(
  user: SessionUser,
  input: {
    orderId: string;
    storeId?: string | null;
    changes: Array<{ lineId: string; quantity: number; targetStatus: 'RETURNED' | 'DAMAGED' | 'LOST'; storeId?: string | null }>;
    reason: string;
    idempotencyKey?: string | null;
  },
): Promise<{ orderId: string; entries: number }> {
  const result = await recordReturnAwareLineChanges(user, {
    orderId: input.orderId,
    storeId: input.storeId,
    reason: input.reason,
    idempotencyKey: input.idempotencyKey,
    changes: input.changes.map((change) => ({
      lineId: change.lineId,
      quantity: change.quantity,
      targetStatus: change.targetStatus,
      transitStoreId: change.storeId ?? input.storeId ?? null,
    })),
  });
  return { orderId: result.orderId, entries: input.changes.length };
}

/**
 * Records a refund against an order. Capped at what the customer actually paid,
 * minus refunds already given, unless the actor holds `refunds.override`.
 */
export async function recordRefund(
  user: SessionUser,
  input: RecordRefundInput,
  options: { canOverride: boolean },
): Promise<{ id: string; code: string; amount: string; refundedTotal: string }> {
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'refund.record');
    if (!(await lockOrderRow(tx, input.orderId))) throw new NotFoundError('Order');
    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: { id: true, code: true, storeId: true, status: true, isExchange: true, customerCollectable: true, collectedAmount: true, amountPaid: true, refundedAmount: true },
    });
    if (!order) throw new NotFoundError('Order');
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
    await assertNoAccountedPaymentForRefund(tx, input.orderId);
    assertOrderNotCancelledExchange(order);
    if (!REFUNDABLE_ORDER_STATUSES.includes(order.status)) {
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
    await recalculateOrderTotals(tx, order.id);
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

/** Reverse the original Complete → Incoming transit movement and restore its line. */
async function restoreCancelledExchangeLineTx(
  tx: Tx,
  user: SessionUser,
  original: { id: string; code: string; storeId: string },
  link: { id: string; originalLineId: string; quantity: number; transitStoreId: string | null },
  line: { id: string; stockItemId: string; status: OrderLineStatus; quantity: number; exchangedQuantity: number },
  reason: string,
): Promise<void> {
  if (line.status !== 'EXCHANGE_PROCESSING') {
    throw new DomainError('The linked original quantity is no longer in exchange processing.', 'NOT_IN_EXCHANGE');
  }
  if (line.quantity !== link.quantity || line.exchangedQuantity < link.quantity) {
    throw new DomainError('The linked exchange quantity no longer matches its original line.', 'EXCHANGE_LINE_MISMATCH');
  }

  const movements = await tx.inventoryMovement.findMany({
    where: {
      orderLineId: line.id,
      referenceType: 'ORDER',
      referenceId: original.id,
      movementType: 'EXCHANGE',
      sourceBucket: 'COMPLETE',
      destinationBucket: 'INCOMING_TRANSIT',
      reversesMovementId: null,
      reversedByMovements: { none: {} },
    },
    select: {
      id: true,
      stockItemId: true,
      sourceBucket: true,
      destinationBucket: true,
      sourceStoreId: true,
      destinationStoreId: true,
      quantity: true,
      referenceType: true,
      referenceId: true,
      referenceNumber: true,
      orderLineId: true,
      purchaseLineId: true,
      receiptLineId: true,
      adjustmentLineId: true,
      transferLineId: true,
    },
  });
  const transitStoreId = link.transitStoreId ?? original.storeId;
  if (
    movements.length !== 1 ||
    movements[0]!.stockItemId !== line.stockItemId ||
    movements[0]!.quantity !== link.quantity ||
    movements[0]!.sourceStoreId !== original.storeId ||
    movements[0]!.destinationStoreId !== transitStoreId
  ) {
    throw new DomainError('The original exchange movement could not be verified for reversal.', 'EXCHANGE_MOVEMENT_MISSING');
  }

  await reverseMovements(
    tx,
    movements,
    { reason: `Exchange cancellation: ${reason}`, type: 'REVERSAL' },
    { actorId: user.id, actorName: user.name, referenceLabel: original.code },
  );
  await tx.orderLine.update({
    where: { id: line.id },
    data: {
      status: 'DELIVERED',
      exchangedQuantity: Math.max(0, line.exchangedQuantity - link.quantity),
      transitStoreId: null,
    },
  });
  await tx.orderStatusHistory.create({
    data: {
      orderId: original.id,
      fromStatus: 'EXCHANGE_PROCESSING',
      toStatus: 'DELIVERED',
      scope: 'LINE',
      orderLineId: line.id,
      quantity: link.quantity,
      reason,
      actorId: user.id,
      actorName: user.name,
      isSystem: false,
    },
  });
}

/** Cancels the replacement and all of its pending links atomically. */
async function cancelExchangeOrderTx(
  tx: Tx,
  user: SessionUser,
  exchangeOrderId: string,
  reason: string,
): Promise<{ originalOrderId: string }> {
  const order = await tx.order.findUnique({
    where: { id: exchangeOrderId },
    select: {
      id: true,
      code: true,
      storeId: true,
      status: true,
      isExchange: true,
      courierStatus: true,
      originalOrderId: true,
      consignment: { select: { id: true, cancelledAt: true } },
      exchangeLinksAsNew: {
        select: {
          id: true,
          originalOrderId: true,
          originalLineId: true,
          quantity: true,
          status: true,
          transitStoreId: true,
          acceptedAt: true,
        },
      },
      lines: { select: { id: true, status: true } },
    },
  });
  if (!order) throw new NotFoundError('Exchange order');
  if (!order.isExchange || !order.originalOrderId) throw new DomainError('This order is not an exchange order.', 'NOT_EXCHANGE');
  if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to this order.');
  const original = await tx.order.findUnique({
    where: { id: order.originalOrderId },
    select: { id: true, code: true, storeId: true },
  });
  if (!original) throw new NotFoundError('Original order');
  if (!canAccessStore(user, original.storeId)) throw new ForbiddenError('You do not have access to the original order.');
  if (order.exchangeLinksAsNew.length === 0) {
    throw new DomainError('This exchange order has no linked original quantities.', 'EXCHANGE_LINKS_MISSING');
  }
  if (order.exchangeLinksAsNew.some((link) => link.acceptedAt || link.status === 'EXCHANGED')) {
    throw new DomainError('Original goods have already been received for this exchange; it can no longer be cancelled.', 'EXCHANGE_RECEIVED');
  }
  if (order.exchangeLinksAsNew.some((link) => link.status !== 'PROCESSING' && link.status !== 'CANCELLED')) {
    throw new DomainError('The exchange has already been settled and can no longer be cancelled.', 'EXCHANGE_SETTLED');
  }
  if (order.exchangeLinksAsNew.some((link) => link.originalOrderId !== original.id)) {
    throw new DomainError('This exchange contains a link to a different original order.', 'EXCHANGE_LINK_MISMATCH');
  }
  if (
    order.status === 'CANCELLED' &&
    order.exchangeLinksAsNew.every((link) => link.status === 'CANCELLED') &&
    order.lines.every((line) => line.status === 'CANCELLED')
  ) {
    return { originalOrderId: original.id };
  }

  const replacementCannotCancel =
    POST_DISPATCH_ORDER_STATUSES.includes(order.status) ||
    order.lines.some((line) => ['DISPATCHED', 'DELIVERED', 'RETURN_PROCESSING', 'EXCHANGE_PROCESSING', 'RETURNED', 'EXCHANGED', 'DAMAGED', 'LOST'].includes(line.status));
  if (replacementCannotCancel) {
    throw new DomainError('A replacement parcel that has been dispatched or received cannot be cancelled.', 'ALREADY_DISPATCHED');
  }

  const activeLinks = order.exchangeLinksAsNew.filter((link) => link.status === 'PROCESSING');
  const originalLines = activeLinks.length > 0
    ? await tx.orderLine.findMany({
        where: { orderId: original.id, id: { in: activeLinks.map((link) => link.originalLineId) } },
        select: { id: true, stockItemId: true, status: true, quantity: true, exchangedQuantity: true },
      })
    : [];
  const linesById = new Map(originalLines.map((line) => [line.id, line]));
  for (const link of activeLinks) {
    const line = linesById.get(link.originalLineId);
    if (!line) throw new DomainError('A linked original line no longer belongs to the original order.', 'EXCHANGE_LINK_MISMATCH');
    if (line.status !== 'EXCHANGE_PROCESSING') {
      throw new DomainError('A linked original quantity is no longer in exchange processing.', 'NOT_IN_EXCHANGE');
    }
    if (line.quantity !== link.quantity || line.exchangedQuantity < link.quantity) {
      throw new DomainError('The linked exchange quantity no longer matches its original line.', 'EXCHANGE_LINE_MISMATCH');
    }
  }

  // Claim all outstanding links before touching stock. A concurrent receipt wins
  // the same row-level condition or this transaction rolls back without changes.
  if (activeLinks.length > 0) {
    const claimed = await tx.exchangeLink.updateMany({
      where: { id: { in: activeLinks.map((link) => link.id) }, status: 'PROCESSING', acceptedAt: null },
      data: { status: 'CANCELLED', reversalReason: reason },
    });
    if (claimed.count !== activeLinks.length) {
      throw new DomainError('An exchange link was received or changed while cancellation was in progress.', 'EXCHANGE_SETTLED');
    }
  }

  // The replacement's normal order cancellation releases its Booked quantities.
  // It is deliberately not sent to the courier cancellation API: an already-live
  // consignment is preserved and shown as an operational warning instead.
  const hasOpenReplacementLines = order.lines.some((line) => line.status !== 'CANCELLED');
  if (order.status !== 'CANCELLED' || hasOpenReplacementLines) {
    await import('@/features/orders/service').then((module) => module.changeOrderStatus(
      user,
      { orderId: order.id, status: 'CANCELLED', reason },
      tx,
      { allowExchangeCancellation: true },
    ));
  }

  for (const link of activeLinks) {
    const line = linesById.get(link.originalLineId)!;
    await restoreCancelledExchangeLineTx(tx, user, original, link, line, reason);
  }
  await rederiveOrderStatusTx(tx, original.id, { user, reason: `Exchange order ${order.code} cancelled` });
  await recalculateOrderFinancials(tx, original.id);

  const activeCourierBooking = Boolean(order.consignment && !order.consignment.cancelledAt && order.courierStatus !== 'CANCELLED');
  if (activeCourierBooking) {
    await tx.orderDeliveryLog.create({
      data: {
        orderId: order.id,
        event: 'EXCHANGE_CANCELLED_WITH_ACTIVE_COURIER_BOOKING',
        detail: 'The exchange replacement was cancelled, but its courier booking remains active. This order is now view-only; resolve the carrier booking outside the order workflow.',
        actorId: user.id,
        actorName: user.name,
      },
    });
  }
  await recordActivity(tx, user, {
    module: 'exchanges',
    action: 'EXCHANGE_ORDER_CANCELLED',
    entityType: 'Order',
    entityId: order.id,
    entityRef: order.code,
    storeId: order.storeId,
    reason,
    afterData: {
      originalOrderId: original.id,
      cancelledLinkIds: activeLinks.map((link) => link.id),
      replacementReservationsReleased: true,
      activeCourierBooking,
    },
  });
  return { originalOrderId: original.id };
}

/**
 * Cancels an exchange replacement before dispatch or receipt. The replacement's
 * reservations are released and every pending original link is reversed to
 * Delivered in the same transaction.
 */
export async function cancelExchangeOrder(user: SessionUser, exchangeOrderId: string, reason: string): Promise<{ originalOrderId: string }> {
  requireExchangePermissions(user, 'exchanges.manage', 'orders.cancel');
  if (reason.trim().length < 5) throw new ValidationError('A reason of at least 5 characters is required.', { reason: ['Required'] });
  return withTransaction((tx) => cancelExchangeOrderTx(tx, user, exchangeOrderId, reason));
}

/**
 * Receives the original goods of an exchange: Exchange processing → Exchanged
 * moves Incoming transit → Available and completes the link.
 */
export async function receiveExchangeGoods(
  user: SessionUser,
  input: ReceiveExchangeGoodsInput,
): Promise<{ orderId: string; exchangeOrderId: string; units: number }> {
  requireExchangePermissions(user, 'exchanges.manage');
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'exchange.receive');
    const link = await tx.exchangeLink.findUnique({
      where: { id: input.exchangeLinkId },
      select: {
        id: true,
        quantity: true,
        status: true,
        acceptedAt: true,
        transitStoreId: true,
        originalOrderId: true,
        originalLineId: true,
        exchangeOrderId: true,
        exchangeOrder: { select: { id: true, storeId: true, status: true, isExchange: true, originalOrderId: true } },
      },
    });
    if (!link) throw new NotFoundError('Exchange link');
    if (link.status !== 'PROCESSING' || link.acceptedAt) {
      throw new DomainError('This exchange has already been settled.', 'EXCHANGE_SETTLED');
    }
    if (!link.exchangeOrderId || !link.exchangeOrder || !link.exchangeOrder.isExchange || link.exchangeOrder.originalOrderId !== link.originalOrderId) {
      throw new DomainError('This exchange link has no valid replacement order.', 'EXCHANGE_LINK_MISMATCH');
    }
    if (link.exchangeOrder.status === 'CANCELLED') {
      throw new DomainError('The replacement order is cancelled, so its original goods cannot be received.', 'EXCHANGE_CANCELLED');
    }

    const original = await tx.order.findUnique({
      where: { id: link.originalOrderId },
      select: { id: true, code: true, storeId: true },
    });
    if (!original) throw new NotFoundError('Original order');
    const receivingStoreId = link.transitStoreId ?? original.storeId;
    if (!canAccessStore(user, original.storeId) || !canAccessStore(user, link.exchangeOrder.storeId) || !canAccessStore(user, receivingStoreId)) {
      throw new ForbiddenError('You do not have access to every store involved in this exchange receipt.');
    }
    if (input.storeId !== receivingStoreId) {
      throw new DomainError('Receive the original goods at the store holding this exchange in transit.', 'EXCHANGE_STORE_MISMATCH');
    }

    const line = await tx.orderLine.findUnique({
      where: { id: link.originalLineId },
      select: { id: true, stockItemId: true, status: true, quantity: true, returnedQuantity: true, exchangedQuantity: true },
    });
    if (!line || line.status !== 'EXCHANGE_PROCESSING') {
      throw new DomainError('The original quantity is no longer in exchange processing.', 'NOT_IN_EXCHANGE');
    }
    if (line.quantity !== link.quantity || line.exchangedQuantity < link.quantity) {
      throw new DomainError('The linked exchange quantity no longer matches its original line.', 'EXCHANGE_LINE_MISMATCH');
    }

    // Claim finality before posting inventory. Cancellation uses the same
    // conditional update, so only one operation can settle a link.
    const claimed = await tx.exchangeLink.updateMany({
      where: { id: link.id, status: 'PROCESSING', acceptedAt: null },
      data: { status: 'EXCHANGED', acceptedAt: new Date(), acceptedById: user.id, acceptedByName: user.name },
    });
    if (claimed.count !== 1) throw new DomainError('This exchange has already been settled.', 'EXCHANGE_SETTLED');

    await applyLineTransitions(
      tx,
      { userId: user.id, userName: user.name },
      {
        orderId: original.id,
        orderCode: original.code,
        orderStoreId: original.storeId,
        reason: input.note ?? 'Original exchange goods received and accepted',
        transitions: [{
          line,
          request: { lineId: line.id, quantity: link.quantity, targetStatus: 'EXCHANGED', transitStoreId: receivingStoreId },
        }],
      },
    );
    await rederiveOrderStatusTx(tx, original.id, { user, reason: 'Exchange goods received' });
    await recalculateOrderFinancials(tx, original.id);
    await recordActivity(tx, user, {
      module: 'exchanges',
      action: 'EXCHANGE_GOODS_RECEIVED',
      entityType: 'ExchangeLink',
      entityId: link.id,
      storeId: original.storeId,
      reason: input.note ?? null,
      afterData: { quantity: link.quantity, exchangeOrderId: link.exchangeOrderId, receivingStoreId },
    });
    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey, scope: 'exchange.receive' }, data: { resultRef: link.id } });
    return { orderId: original.id, exchangeOrderId: link.exchangeOrderId, units: link.quantity };
  });
}

/**
 * Backward-compatible link endpoint. Cancelling any link cancels its entire
 * replacement order because replacement lines are not mapped one-to-one to
 * original links; cancelling less would leave stock reservations ambiguous.
 */
export async function cancelExchange(
  user: SessionUser,
  exchangeLinkId: string,
  reason: string,
): Promise<{ orderId: string; exchangeOrderId: string }> {
  requireExchangePermissions(user, 'exchanges.manage', 'orders.cancel');
  if (reason.trim().length < 5) throw new ValidationError('A reason of at least 5 characters is required.', { reason: ['Required'] });
  return withTransaction(async (tx) => {
    const link = await tx.exchangeLink.findUnique({
      where: { id: exchangeLinkId },
      select: { id: true, originalOrderId: true, exchangeOrderId: true },
    });
    if (!link) throw new NotFoundError('Exchange link');
    if (!link.exchangeOrderId) throw new DomainError('This exchange link has no replacement order to cancel.', 'EXCHANGE_ORDER_MISSING');
    const result = await cancelExchangeOrderTx(tx, user, link.exchangeOrderId, reason);
    if (result.originalOrderId !== link.originalOrderId) {
      throw new DomainError('This exchange link points to a different original order.', 'EXCHANGE_LINK_MISMATCH');
    }
    return { orderId: result.originalOrderId, exchangeOrderId: link.exchangeOrderId };
  });
}

export async function getReturnContext(orderId: string, user: SessionUser) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      code: true,
      storeId: true,
      status: true,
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
          exchangedQuantity: true,
          stockItemId: true,
          position: true,
          sourceOrderLineId: true,
          splitFromPosition: true,
          transitStoreId: true,
          metadata: true,
        },
      },
      returnEntries: {
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          code: true,
          orderLineId: true,
          quantity: true,
          reasonKind: true,
          status: true,
          transitStoreId: true,
          note: true,
          createdAt: true,
          actorName: true,
        },
      },
      refunds: { orderBy: { createdAt: 'desc' }, select: { id: true, code: true, amount: true, method: true, reasonKind: true, isOverride: true, refundDate: true, note: true, actorName: true } },
      exchangeLinks: {
        select: {
          id: true,
          quantity: true,
          status: true,
          originalLineId: true,
          exchangeOrderId: true,
          transitStoreId: true,
          acceptedAt: true,
          acceptedByName: true,
          actorName: true,
          originalLine: { select: { productTitle: true, variantLabel: true, sku: true, position: true, status: true } },
          exchangeOrder: { select: { id: true, code: true, status: true, storeId: true, customerCollectable: true, orderDate: true } },
        },
      },
      exchangeOrders: { select: { id: true, code: true, status: true, customerCollectable: true, orderDate: true } },
      originalOrder: { select: { id: true, code: true, status: true } },
      exchangeLinksAsNew: {
        select: {
          id: true,
          quantity: true,
          status: true,
          transitStoreId: true,
          acceptedAt: true,
          acceptedByName: true,
          originalOrder: { select: { id: true, code: true, status: true } },
          originalLine: { select: { id: true, productTitle: true, variantLabel: true, sku: true, position: true, status: true } },
        },
      },
    },
  });
  if (!order) throw new NotFoundError('Order');
  if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');

  const paid = order.collectedAmount ?? order.amountPaid ?? dec(0);
  const refundable = money(dec(paid).minus(order.refundedAmount));
  const units = order.lines.map((line) => ({
    ...line,
    returnable: Math.max(0, line.quantity - line.returnedQuantity - line.exchangedQuantity),
  }));
  const openReturns = order.returnEntries.filter((entry) => entry.status === 'RETURN_PROCESSING').length;
  const inTransit = order.lines.reduce((total, line) => total + (line.status === 'RETURN_PROCESSING' || line.status === 'EXCHANGE_PROCESSING' ? line.quantity : 0), 0);

  return {
    order,
    lines: units,
    refundable,
    paid,
    openReturns,
    inTransit,
    canStartReturn: RETURN_HOME_STATUSES.includes(order.status) && units.some((line) => line.returnable > 0),
    canRefund: REFUNDABLE_ORDER_STATUSES.includes(order.status),
    // The order header can be a mixed summary such as PD_PROCESSING while
    // independently Delivered quantities remain available for exchange.
    canExchange: units.some((line) => line.status === 'DELIVERED' && line.returnable > 0),
  };
}

/**
 * What the create-order form needs to open prefilled for an exchange (§9.2).
 * Browser state only: nothing is persisted until the replacement is submitted.
 */
export async function getExchangeDraft(
  user: SessionUser,
  originalOrderId: string,
  selections: Array<{ orderLineId: string; quantity: number }>,
) {
  if (selections.length === 0 || new Set(selections.map((selection) => selection.orderLineId)).size !== selections.length) return null;
  const order = await prisma.order.findUnique({
    where: { id: originalOrderId },
    select: {
      id: true,
      code: true,
      storeId: true,
      channel: true,
      customerId: true,
      customerName: true,
      customerPhone: true,
      customerAltPhone: true,
      deliveryAddress: true,
      deliveryDistrict: true,
      deliveryUpazila: true,
      deliveryNote: true,
      lines: {
        where: { id: { in: selections.map((selection) => selection.orderLineId) } },
        select: { id: true, stockItemId: true, quantity: true, status: true, returnedQuantity: true, exchangedQuantity: true, productTitle: true, variantLabel: true, sku: true },
      },
    },
  });
  if (!order) throw new NotFoundError('Order');
  if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to the original order.');
  if (order.lines.length !== selections.length) return null;

  const lines = selections.map((selection) => {
    const line = order.lines.find((candidate) => candidate.id === selection.orderLineId);
    if (!line || line.status !== 'DELIVERED') return null;
    const available = line.quantity - line.returnedQuantity - line.exchangedQuantity;
    if (!Number.isInteger(selection.quantity) || selection.quantity <= 0 || selection.quantity > available) return null;
    return { ...selection, line };
  });
  if (lines.some((line) => line === null)) return null;

  return {
    originalOrder: { id: order.id, code: order.code },
    storeId: order.storeId,
    channel: order.channel,
    customer: {
      id: order.customerId,
      name: order.customerName,
      phone: order.customerPhone ?? '',
      altPhone: order.customerAltPhone ?? '',
      address: order.deliveryAddress ?? '',
      district: order.deliveryDistrict ?? '',
      upazila: order.deliveryUpazila ?? '',
      note: order.deliveryNote ?? '',
    },
    selections: lines.map((selected) => ({
      orderLineId: selected!.orderLineId,
      quantity: selected!.quantity,
      productTitle: selected!.line.productTitle,
      variantLabel: selected!.line.variantLabel,
      sku: selected!.line.sku,
    })),
  };
}

export type ReturnContext = Awaited<ReturnType<typeof getReturnContext>>;

/** The returns-and-exchanges tab plus the related-orders view (§9). */
export function returnsAndExchanges(context: ReturnContext) {
  const lineById = new Map(context.lines.map((line) => [line.id, line]));
  const returns = context.order.returnEntries.map((entry) => {
    const line = lineById.get(entry.orderLineId);
    return {
      ...entry,
      expected: entry.quantity,
      received: entry.status === 'RETURN_PROCESSING' ? 0 : entry.quantity,
      outstanding: entry.status === 'RETURN_PROCESSING' ? entry.quantity : 0,
      dispositionOutstanding: 0,
      productTitle: line?.productTitle ?? 'item',
      variantLabel: line?.variantLabel ?? null,
      sku: line?.sku ?? '',
      outcome: entry.status === 'RETURN_PROCESSING' ? 'In transit' : LINE_STATUS_LABELS[entry.status as keyof typeof LINE_STATUS_LABELS] ?? entry.status,
    };
  });

  const exchanges = context.order.exchangeLinks.map((link) => ({
    ...link,
    goodsReceivedQuantity: link.status === 'EXCHANGED' ? link.quantity : 0,
    goodsOutstandingQuantity: link.status === 'EXCHANGED' ? 0 : link.quantity,
    originalLine: link.originalLine,
  }));

  return { returns, exchanges };
}

/** The original order as seen from an exchange order, including covered quantities. */
export function exchangeCoverage(context: ReturnContext) {
  const links = context.order.exchangeLinksAsNew;
  if (links.length === 0) return null;
  return {
    originalOrder: links[0]!.originalOrder,
    lines: links.map((link) => ({ ...link, originalLine: link.originalLine })),
    units: links.reduce((total, link) => total + link.quantity, 0),
  };
}

/** Compact list for the returns index page. */
export async function listReturns(user: SessionUser, params: { status?: string; q?: string } = {}) {
  const conditions: Prisma.ReturnEntryWhereInput[] = [];
  if (!user.isAdministrator) {
    conditions.push({ order: { is: { storeId: { in: user.storeIds.length ? user.storeIds : ['__none__'] } } } });
  }
  if (params.status && params.status !== 'ALL') conditions.push({ status: params.status });
  if (params.q) conditions.push({ OR: [{ code: { contains: params.q, mode: 'insensitive' } }, { order: { is: { code: { contains: params.q, mode: 'insensitive' } } } }] });
  const where: Prisma.ReturnEntryWhereInput = conditions.length > 0 ? { AND: conditions } : {};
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
      transitStoreId: true,
      createdAt: true,
      order: { select: { id: true, code: true, customerName: true } },
      orderLine: { select: { productTitle: true, variantLabel: true, sku: true, status: true } },
    },
  });
}
