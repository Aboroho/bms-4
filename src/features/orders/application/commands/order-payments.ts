import 'server-only';
import { type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { dec, money } from '@/lib/money';
import { priceOrder } from '@/features/orders/domain/pricing';
import { recalculateOrderFinancials } from '@/features/financials/application/workflows/recalculation';
import { type SessionUser } from '@/lib/auth/session';
import { assertOrderNotCancelledExchange } from '../../domain/policies/order-workflow.policy';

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
      customerCollectable: totals.customerCollectable,
    },
  });
  await recalculateOrderFinancials(tx, orderId);
}

export async function recordEcommerceOnlinePayment(
  user: SessionUser | null,
  input: { siteId: string; orderId: string; amount: string; provider: 'BKASH'; transactionId: string },
  transaction?: Tx,
): Promise<void> {
  const apply = async (tx: Tx) => {
    const order = await tx.order.findFirst({
      where: { id: input.orderId, ecommerceOrder: { siteId: input.siteId, paymentMethod: input.provider } },
      select: {
        id: true,
        code: true,
        status: true,
        customerCollectable: true,
        amountPaid: true,
        collectedAmount: true,
        ecommerceOrder: { select: { paymentStatus: true } },
      },
    });
    if (!order) throw new NotFoundError('Pending Ecommerce payment order');
    const paid = money(dec(input.amount));
    if (!paid.greaterThan(0) || !paid.equals(order.customerCollectable)) {
      throw new ValidationError('The verified online payment must exactly match the server-calculated order total.');
    }
    if (order.ecommerceOrder?.paymentStatus === 'PAID' || dec(order.amountPaid ?? 0).greaterThan(0)) {
      if (dec(order.amountPaid ?? 0).equals(paid) && dec(order.collectedAmount ?? 0).equals(paid)) return;
      throw new ConflictError('This Ecommerce order already has a different payment recorded.');
    }
    if (order.status === 'CANCELLED') throw new ConflictError('A cancelled order cannot receive an Ecommerce payment.');
    await tx.order.update({
      where: { id: order.id },
      data: { amountPaid: paid, collectedAmount: paid, version: { increment: 1 } },
    });
    await tx.ecommerceOrder.update({ where: { orderId: order.id }, data: { paymentStatus: 'PAID' } });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'ECOMMERCE_ONLINE_PAYMENT_CAPTURED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      reason: `${input.provider} payment verified server-side.`,
      beforeData: { amountPaid: order.amountPaid?.toString() ?? null, collectedAmount: order.collectedAmount?.toString() ?? null },
      afterData: { amountPaid: paid.toFixed(2), collectedAmount: paid.toFixed(2), provider: input.provider, transactionId: input.transactionId },
    });
    await recalculateOrderFinancials(tx, order.id);
  };

  if (transaction) await apply(transaction);
  else await withTransaction(apply);
}

export async function recordCollectedAmount(user: SessionUser, orderId: string, amount: string, note?: string | null): Promise<void> {
  await withTransaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: { id: true, code: true, status: true, isExchange: true, customerCollectable: true, collectedAmount: true, refundedAmount: true },
    });
    if (!order) throw new NotFoundError('Order');
    assertOrderNotCancelledExchange(order);
    const collected = money(dec(amount));
    if (collected.greaterThan(order.customerCollectable)) {
      throw new DomainError(`Collected amount cannot exceed the customer collectable amount (${order.customerCollectable.toString()}).`, 'OVER_COLLECTION');
    }
    if (collected.lessThan(0)) throw new ValidationError('Collected amount cannot be negative.');
    await tx.order.update({ where: { id: orderId }, data: { collectedAmount: collected, version: { increment: 1 } } });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'ORDER_COLLECTED_UPDATED',
      entityType: 'Order',
      entityId: orderId,
      entityRef: order.code,
      reason: note ?? null,
      beforeData: { collected: order.collectedAmount?.toString() ?? null },
      afterData: { collected: collected.toString() },
    });
    await recalculateOrderFinancials(tx, orderId);
  });
}
