import 'server-only';
import type { OrderLineStatus, OrderStatus, ReturnReasonKind } from '@prisma/client';
import { type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { nextDocumentNumber } from '@/lib/documents';
import { dec, money, sum } from '@/lib/money';
import { parseBusinessDate } from '@/lib/dates';

import { assertOrderNotCancelledExchange } from '@/features/orders/shared';
import { permissionForLineTransition, isWorkflowOnlyLineStatus } from '@/features/orders/domain/status';
import { recordLineStatusChangesTx, type LineStatusChange } from '@/features/orders/server';
import { lockAccountingBatchRow, lockOrderRow, recalculateOrderFinancials } from '@/features/financials/server';
import { canTransitionLine, LINE_STATUS_LABELS } from '@/features/orders/shared';
import { POST_DISPATCH_ORDER_STATUSES } from '@/features/orders/shared';
import type { CreateReturnInput, RecordRefundInput } from '@/features/returns/schemas/returns.schema';
import { can, hasStoreAccess, requireResourceStorePermission } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';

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
    if (!hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to this order.');
    /*
     * Starting a return is its own granular capability, checked against the
     * store that owns this order. It is not implied by viewing returns or by
     * any order-level permission.
     */
    requireResourceStorePermission(user, order.storeId, 'returns.lines.start_processing');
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
      select: {
        id: true,
        code: true,
        storeId: true,
        status: true,
        isExchange: true,
        collections: { select: { amount: true } },
        refunds: { select: { amount: true } },
      },
    });
    if (!order) throw new NotFoundError('Order');
    if (!hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
    await assertNoAccountedPaymentForRefund(tx, input.orderId);
    assertOrderNotCancelledExchange(order);
    if (!REFUNDABLE_ORDER_STATUSES.includes(order.status)) {
      throw new DomainError('A refund can only be recorded once the order has been dispatched or delivered.', 'ORDER_NOT_REFUNDABLE');
    }

    // Refunds are capped by money actually collected (every source), and the
    // refund records themselves are the authoritative refunded total.
    const paid = money(sum(order.collections.map((collection) => collection.amount)));
    const amount = money(dec(input.amount));
    if (amount.lessThanOrEqualTo(0)) throw new ValidationError('Enter a refund amount greater than zero.');
    const alreadyRefunded = money(sum(order.refunds.map((refund) => refund.amount)));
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
    await recalculateOrderFinancials(tx, order.id);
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

export const RETURN_HOME_STATUSES: OrderStatus[] = POST_DISPATCH_ORDER_STATUSES;

export const REFUNDABLE_ORDER_STATUSES: OrderStatus[] = POST_DISPATCH_ORDER_STATUSES;

/** A refund and its order P/L must not land after an associated payment is finalized. */
async function assertNoAccountedPaymentForRefund(tx: Tx, orderId: string): Promise<void> {
  // A closed accounting period is immutable. The check reads the order's payment
  // batch snapshot, which is the source an accounting batch was closed on.
  const snapshot = await tx.paymentBatchOrder.findUnique({
    where: { orderId },
    select: { paymentBatchId: true, paymentBatch: { select: { accountingBatchId: true, accountingBatch: { select: { accountingStatus: true } } } } },
  });
  if (!snapshot?.paymentBatch.accountingBatchId) return;
  const status = await lockAccountingBatchRow(tx, snapshot.paymentBatch.accountingBatchId);
  if (status?.accountingStatus === 'ACCOUNTED') {
    throw new DomainError('A refund cannot be recorded for an order in a closed accounting batch. Reopen the accounting batch first.', 'ACCOUNTED_PAYMENT_REFUND_BLOCKED');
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
  if (!hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to this order.');
  if (input.storeId && input.storeId !== order.storeId) {
    throw new ForbiddenError('Returns must remain at the initiating order\'s store.');
  }
  /*
   * Authoritative line-item authorization. Every requested outcome is checked
   * against the order's own store, so a forged body or a different active store
   * can never widen the grant. The same check runs for a single-line change and
   * for a bulk submission — there is one writer and one rule.
   */
  for (const change of input.changes) {
    if (isWorkflowOnlyLineStatus(change.targetStatus)) {
      throw new DomainError(
        change.targetStatus === 'EXCHANGE_PROCESSING'
          ? 'Exchange processing only begins through the exchange creation workflow.'
          : change.targetStatus === 'EXCHANGED'
            ? 'Exchanged is only recorded through the exchange receipt workflow.'
            : 'Ready Parcel packaging is the only workflow that can assign Packaged.',
        change.targetStatus === 'PACKAGED' ? 'WORKFLOW_ONLY' : 'EXCHANGE_MANAGED',
      );
    }
    requireResourceStorePermission(user, order.storeId, permissionForLineTransition(change.targetStatus));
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
