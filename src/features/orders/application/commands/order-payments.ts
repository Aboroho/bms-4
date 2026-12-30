import 'server-only';
import { type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { dec, money, sum } from '@/lib/money';
import { priceOrder } from '@/features/orders/domain/pricing';
import { lockOrderFinancialContext, recalculateOrderFinancials } from '@/features/financials/server';
import { recordOrderCollection, syncOrderCollectable } from '@/features/financials/server';

import { assertOrderNotCancelledExchange } from '../../domain/policies/order-workflow.policy';
import { type SessionUser } from '@/lib/auth/session';

/**
 * Order money inputs.
 *
 * `Order` only stores pricing inputs (gross, discounts, delivery charge). The
 * authoritative collectable amount is written to `OrderCollectable` and every
 * receipt of money is an append-only `OrderCollection` row.
 */

export async function recalculateOrderTotals(tx: Tx, orderId: string): Promise<void> {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      deliveryCharge: true,
      orderDiscountType: true,
      orderDiscountValue: true,
      lines: { where: { status: { not: 'CANCELLED' } }, select: { quantity: true, unitPrice: true, discountType: true, discountValue: true } },
    },
  });
  if (!order) return;
  const totals = priceOrder({
    lines: order.lines.map((line) => ({
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      discountType: (line.discountType as 'FIXED' | 'PERCENT' | null) ?? null,
      discountValue: line.discountValue,
    })),
    deliveryCharge: order.deliveryCharge,
    orderDiscountType: (order.orderDiscountType as 'FIXED' | 'PERCENT' | null) ?? null,
    orderDiscountValue: order.orderDiscountValue,
  });
  await tx.order.update({
    where: { id: orderId },
    data: {
      grossAmount: totals.grossAmount,
      lineDiscountTotal: totals.lineDiscountTotal,
      orderDiscountAmount: totals.orderDiscountAmount,
    },
  });
  await syncOrderCollectable(tx, orderId);
  await recalculateOrderFinancials(tx, orderId);
}

export async function recordEcommerceOnlinePayment(
  user: SessionUser | null,
  input: { siteId: string; orderId: string; amount: string; provider: 'BKASH' | 'SSLCOMMERZ'; transactionId: string },
  transaction?: Tx,
): Promise<void> {
  const sourceKey = `ecommerce:${input.siteId}:${input.transactionId}`.slice(0, 120);
  const apply = async (tx: Tx) => {
    const order = await tx.order.findFirst({
      where: { id: input.orderId, ecommerceOrder: { siteId: input.siteId, paymentMethod: input.provider } },
      select: {
        id: true,
        code: true,
        status: true,
        collectable: { select: { amount: true } },
        collections: { where: { source: 'ONLINE' }, select: { amount: true, sourceKey: true } },
        ecommerceOrder: { select: { paymentStatus: true } },
      },
    });
    if (!order) throw new NotFoundError('Pending Ecommerce payment order');
    const paid = money(dec(input.amount));
    const collectable = order.collectable?.amount ?? null;
    if (!paid.greaterThan(0) || collectable === null || !paid.equals(collectable)) {
      throw new ValidationError('The verified online payment must exactly match the server-calculated order total.');
    }
    const existingOnline = sum(order.collections.map((collection) => collection.amount));
    if (order.ecommerceOrder?.paymentStatus === 'PAID' || existingOnline.greaterThan(0)) {
      const sameTransaction = order.collections.some((collection) => collection.sourceKey === sourceKey && dec(collection.amount).equals(paid));
      if (sameTransaction) return;
      throw new ConflictError('This Ecommerce order already has a different payment recorded.');
    }
    if (order.status === 'CANCELLED') throw new ConflictError('A cancelled order cannot receive an Ecommerce payment.');
    await recordOrderCollection(tx, {
      orderId: order.id,
      amount: paid,
      source: 'ONLINE',
      paymentMethod: input.provider === 'BKASH' ? 'BKASH' : 'OTHER',
      sourceKey,
      externalRef: input.transactionId,
      metadata: { provider: input.provider, siteId: input.siteId, transactionId: input.transactionId },
    });
    await tx.ecommerceOrder.update({ where: { orderId: order.id }, data: { paymentStatus: 'PAID' } });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'ECOMMERCE_ONLINE_PAYMENT_CAPTURED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      reason: `${input.provider} payment verified server-side.`,
      beforeData: { onlineCollected: existingOnline.toFixed(2) },
      afterData: { collected: paid.toFixed(2), provider: input.provider, transactionId: input.transactionId },
    });
  };

  if (transaction) await apply(transaction);
  else await withTransaction(apply);
}

/**
 * Sets the order's total collected money by appending the difference as a manual
 * cash collection.
 *
 * Collections are append-only, so reducing the recorded total is refused here:
 * money that went back to the customer belongs in a refund record.
 */
export async function recordCollectedAmount(user: SessionUser, orderId: string, amount: string, note?: string | null): Promise<void> {
  await withTransaction(async (tx) => {
    // Lock the payment/accounting context before reading the collections the
    // delta is computed from, so a concurrent resync or another collection
    // cannot change the totals underneath the calculation.
    if (!(await lockOrderFinancialContext(tx, orderId))) throw new NotFoundError('Order');
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        code: true,
        status: true,
        isExchange: true,
        collectable: { select: { amount: true } },
        collections: { select: { amount: true } },
      },
    });
    if (!order) throw new NotFoundError('Order');
    assertOrderNotCancelledExchange(order);
    const target = money(dec(amount));
    if (target.lessThan(0)) throw new ValidationError('Collected amount cannot be negative.');
    const collectable = order.collectable?.amount ?? null;
    if (collectable !== null && target.greaterThan(collectable)) {
      throw new DomainError(`Collected amount cannot exceed the customer collectable amount (${collectable.toString()}).`, 'OVER_COLLECTION');
    }
    const current = money(sum(order.collections.map((collection) => collection.amount)));
    const delta = money(target.minus(current));
    if (delta.lessThan(0)) {
      throw new ValidationError('Collected money cannot be reduced here. Record a refund for money returned to the customer.', {
        amount: [`The recorded total is already ${current.toFixed(2)}.`],
      });
    }
    if (delta.isZero()) return;
    await recordOrderCollection(tx, {
      orderId,
      amount: delta,
      source: 'MANUAL',
      paymentMethod: 'CASH',
      externalRef: note ?? null,
      collectedAt: new Date(),
      metadata: { recordedFrom: 'collected-total' },
      actor: { id: user.id, name: user.name },
    });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'ORDER_COLLECTED_UPDATED',
      entityType: 'Order',
      entityId: orderId,
      entityRef: order.code,
      reason: note ?? null,
      beforeData: { collected: current.toFixed(2) },
      afterData: { collected: target.toFixed(2) },
    });
  });
}
