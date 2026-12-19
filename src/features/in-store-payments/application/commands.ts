import 'server-only';
import type { SessionUser } from '@/lib/auth/session';
import { prisma, type Tx } from '@/lib/db';
import { isUniqueConstraintError } from '@/lib/db-utils';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { nextDocumentNumber } from '@/lib/documents';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { lockInStorePaymentRow, lockOrderRow, refreshInStorePaymentSummary } from '@/features/financials/application/workflows/recalculation';
import { addInStorePaymentOrdersSchema, createInStorePaymentSchema, removeInStorePaymentOrdersSchema } from '@/features/in-store-payments/schemas/in-store-payments.schema';
import { ORDER_FINANCIAL_SELECT, OrderFinancialRow, requireInStorePermission, snapshotOrder } from './queries';

export async function createInStorePayment(user: SessionUser, raw: unknown): Promise<{ id: string; reference: string }> {
  requireInStorePermission(user, 'payments.in_store.create');
  const input = createInStorePaymentSchema.parse(raw);
  return prisma.$transaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'in-store-payment.create');
    const reference = await nextDocumentNumber(tx, 'IN_STORE_PAYMENT');
    const payment = await tx.inStorePayment.create({ data: { reference }, select: { id: true, reference: true } });
    const associations = await insertAssociations(tx, user, payment.id, input.orderIds);
    await refreshInStorePaymentSummary(tx, payment.id);
    await recordActivity(tx, user, {
      module: 'in_store_payments',
      action: 'IN_STORE_PAYMENT_CREATED',
      entityType: 'InStorePayment',
      entityId: payment.id,
      entityRef: payment.reference,
      afterData: { orderIds: associations.map((entry) => entry.orderId), orderCount: associations.length },
    });
    await recordActivity(tx, user, {
      module: 'in_store_payments',
      action: 'IN_STORE_PAYMENT_ORDERS_ASSOCIATED',
      entityType: 'InStorePayment',
      entityId: payment.id,
      entityRef: payment.reference,
      afterData: { associations },
    });
    if (input.idempotencyKey) {
      await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey, scope: 'in-store-payment.create' }, data: { resultRef: payment.id } });
    }
    return payment;
  });
}

export async function addOrdersToInStorePayment(user: SessionUser, raw: unknown): Promise<{ paymentId: string; orderIds: string[] }> {
  requireInStorePermission(user, 'payments.in_store.manage');
  const input = addInStorePaymentOrdersSchema.parse(raw);
  return prisma.$transaction(async (tx) => {
    for (const orderId of [...input.orderIds].sort()) {
      if (!(await lockOrderRow(tx, orderId))) throw new NotFoundError('Order');
    }
    const status = await lockInStorePaymentRow(tx, input.paymentId);
    if (!status) throw new NotFoundError('In-store payment');
    if (status === 'ACCOUNTED') throw new ConflictError('Accounted in-store payments and their associations are locked.');
    const payment = await tx.inStorePayment.findUnique({ where: { id: input.paymentId }, select: { id: true, reference: true, accountingBatchId: true } });
    if (!payment) throw new NotFoundError('In-store payment');
    await reserveIdempotencyKey(tx, input.idempotencyKey, `in-store-payment.associate.${payment.id}`);
    const associations = await insertAssociations(tx, user, payment.id, input.orderIds);
    await refreshInStorePaymentSummary(tx, payment.id);
    await recordActivity(tx, user, {
      module: 'in_store_payments',
      action: 'IN_STORE_PAYMENT_ORDERS_ASSOCIATED',
      entityType: 'InStorePayment',
      entityId: payment.id,
      entityRef: payment.reference,
      afterData: { associations },
    });
    if (input.idempotencyKey) {
      await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey, scope: `in-store-payment.associate.${payment.id}` }, data: { resultRef: payment.id } });
    }
    return { paymentId: payment.id, orderIds: associations.map((entry) => entry.orderId) };
  });
}

export async function removeOrdersFromInStorePayment(user: SessionUser, raw: unknown): Promise<{ paymentId: string; orderIds: string[] }> {
  requireInStorePermission(user, 'payments.in_store.manage');
  const input = removeInStorePaymentOrdersSchema.parse(raw);
  return prisma.$transaction(async (tx) => {
    for (const orderId of [...input.orderIds].sort()) {
      if (!(await lockOrderRow(tx, orderId))) throw new NotFoundError('Order');
    }
    const status = await lockInStorePaymentRow(tx, input.paymentId);
    if (!status) throw new NotFoundError('In-store payment');
    if (status === 'ACCOUNTED') throw new ConflictError('Accounted in-store payments and their associations are locked.');
    const payment = await tx.inStorePayment.findUnique({ where: { id: input.paymentId }, select: { id: true, reference: true } });
    if (!payment) throw new NotFoundError('In-store payment');

    const associations = await tx.orderPaymentAssociation.findMany({
      where: { inStorePaymentId: payment.id, orderId: { in: input.orderIds }, isActive: true },
      select: { id: true, orderId: true, amount: true, order: { select: { code: true } } },
    });
    if (associations.length !== input.orderIds.length) throw new ConflictError('One or more orders are no longer associated with this in-store payment.');
    await tx.orderPaymentAssociation.updateMany({
      where: { id: { in: associations.map((association) => association.id) }, inStorePaymentId: payment.id, isActive: true },
      data: {
        isActive: false,
        activeOrderId: null,
        replacedAt: new Date(),
        replacedReason: input.reason,
        actorId: user.id,
        actorName: user.name,
      },
    });
    await refreshInStorePaymentSummary(tx, payment.id);
    await recordActivity(tx, user, {
      module: 'in_store_payments',
      action: 'IN_STORE_PAYMENT_ORDERS_REMOVED',
      entityType: 'InStorePayment',
      entityId: payment.id,
      entityRef: payment.reference,
      reason: input.reason,
      beforeData: { associations: associations.map((association) => ({ orderId: association.orderId, amount: association.amount.toString() })) },
      afterData: { orderIds: input.orderIds, activeOrderCount: Math.max(0, associations.length - input.orderIds.length) },
    });
    return { paymentId: payment.id, orderIds: input.orderIds };
  });
}

function ensureEligibleOrder(order: OrderFinancialRow): void {
  if (order.channel !== 'IN_STORE') throw new ValidationError(`Order ${order.code} is not an in-store order.`);
  if (order.status === 'CANCELLED') throw new ConflictError(`Cancelled order ${order.code} cannot be added to an in-store payment.`);
}

async function insertAssociations(
  tx: Tx,
  user: SessionUser,
  paymentId: string,
  orderIds: string[],
): Promise<Array<{ id: string; orderId: string; orderCode: string; collected: string; profitLoss: string }>> {
  const inserted: Array<{ id: string; orderId: string; orderCode: string; collected: string; profitLoss: string }> = [];
  for (const orderId of [...orderIds].sort()) {
    if (!(await lockOrderRow(tx, orderId))) throw new NotFoundError('Order');
    const order = await tx.order.findUnique({ where: { id: orderId }, select: ORDER_FINANCIAL_SELECT });
    if (!order) throw new NotFoundError('Order');
    ensureEligibleOrder(order);
    const active = await tx.orderPaymentAssociation.findFirst({
      where: { orderId: order.id, isActive: true },
      select: {
        courierPayment: { select: { paymentId: true } },
        inStorePayment: { select: { reference: true } },
      },
    });
    if (active) {
      const owner = active.courierPayment?.paymentId ?? active.inStorePayment?.reference ?? 'another payment';
      throw new ConflictError(`Order ${order.code} is already associated with payment ${owner}.`);
    }
    const snapshot = snapshotOrder(order);
    let association;
    try {
      association = await tx.orderPaymentAssociation.create({
        data: {
          orderId: order.id,
          inStorePaymentId: paymentId,
          activeOrderId: order.id,
          amount: snapshot.totalCollected,
          matchedBy: 'MANUAL',
          actorId: user.id,
          actorName: user.name,
        },
        select: { id: true },
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictError(`Order ${order.code} was associated with another payment at the same time. Nothing was changed.`);
      }
      throw error;
    }
    inserted.push({
      id: association.id,
      orderId: order.id,
      orderCode: order.code,
      collected: snapshot.totalCollected.toString(),
      profitLoss: snapshot.profitLossAmount.toString(),
    });
  }
  return inserted;
}
